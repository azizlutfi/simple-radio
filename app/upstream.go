package app

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"log"
	"mime"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

const (
	liveBufferChunks    = 24
	upstreamIdleTimeout = 10 * time.Second
	upstreamRetryLimit  = 30 * time.Second
)

type Upstream struct {
	mu      sync.Mutex
	session *liveSession
	changed chan struct{}
	status  string
}

// The upstream reader owns each chunk until publishing it. Listeners share
// immutable chunks, so writing to one client never holds the buffer lock.
type liveSession struct {
	stationName string
	startedAt   time.Time
	chunks      [liveBufferChunks][]byte
	next        uint64
}

func NewUpstream(ctx context.Context, address string) (*Upstream, error) {
	endpoint, err := url.Parse(strings.TrimSpace(address))
	if err != nil || endpoint.Hostname() == "" || (endpoint.Scheme != "http" && endpoint.Scheme != "https") {
		return nil, errors.New("RADIO_UPSTREAM_URL must be a direct HTTP(S) MP3 stream URL")
	}
	upstream := &Upstream{changed: make(chan struct{}), status: "connecting"}
	go upstream.run(ctx, endpoint.String())
	return upstream, nil
}

func (u *Upstream) Handler() http.Handler {
	return radioHandler(u.serveStream, u.serveNowPlaying, nil, nil)
}

func (u *Upstream) run(ctx context.Context, address string) {
	delay := time.Second
	for ctx.Err() == nil {
		err := u.relay(ctx, address)

		u.mu.Lock()
		if u.session != nil {
			delay = time.Second
		}
		u.session = nil
		u.status = "reconnecting"
		close(u.changed)
		u.changed = make(chan struct{})
		u.mu.Unlock()

		if ctx.Err() != nil {
			return
		}
		log.Printf("Radio upstream unavailable: %v. Retrying in %s", err, delay)
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
		delay = min(delay*2, upstreamRetryLimit)
	}
}

func (u *Upstream) relay(ctx context.Context, address string) error {
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	watchdog := time.AfterFunc(upstreamIdleTimeout, func() {
		cancel(errors.New("timed out waiting for upstream MP3 audio"))
	})
	defer watchdog.Stop()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return errors.New("could not create the upstream request")
	}
	req.Header.Set("Accept", "audio/mpeg")
	req.Header.Set("Icy-MetaData", "0")
	response, err := http.DefaultClient.Do(req)
	if err != nil {
		if cause := context.Cause(ctx); cause != nil {
			return cause
		}
		var requestError *url.Error
		if errors.As(err, &requestError) {
			return fmt.Errorf("connect to upstream: %w", requestError.Err)
		}
		return err
	}
	defer response.Body.Close()

	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("upstream returned HTTP %d", response.StatusCode)
	}
	contentType, _, err := mime.ParseMediaType(response.Header.Get("Content-Type"))
	if err != nil || (contentType != "audio/mpeg" && contentType != "audio/mp3") {
		return fmt.Errorf("upstream must serve MP3 audio (got %q)", response.Header.Get("Content-Type"))
	}
	if interval := strings.TrimSpace(response.Header.Get("Icy-Metaint")); interval != "" && interval != "0" {
		return errors.New("upstream interleaves ICY metadata despite requesting audio only")
	}

	reader := bufio.NewReader(response.Body)
	if err := alignMP3(reader); err != nil {
		if cause := context.Cause(ctx); cause != nil {
			return cause
		}
		return fmt.Errorf("find first upstream MP3 frame: %w", err)
	}
	session := &liveSession{stationName: response.Header.Get("Icy-Name")}
	for {
		chunk, err := readMP3Chunk(reader)
		if err != nil {
			if cause := context.Cause(ctx); cause != nil {
				return cause
			}
			return fmt.Errorf("read upstream audio: %w", err)
		}
		watchdog.Reset(upstreamIdleTimeout)

		u.mu.Lock()
		if session.next == 0 {
			session.startedAt = time.Now()
			u.session = session
			u.status = "on_air"
		}
		session.chunks[session.next%liveBufferChunks] = chunk
		session.next++
		close(u.changed)
		u.changed = make(chan struct{})
		u.mu.Unlock()
	}
}

// An HTTP client can join partway through a frame. Confirm the next frame too
// before treating a sync marker in the input as a frame boundary.
func alignMP3(reader *bufio.Reader) error {
	for range 64 * 1024 {
		header, err := reader.Peek(4)
		if err != nil {
			return err
		}
		if size, _ := mp3Frame(header); size > 0 {
			candidate, err := reader.Peek(size + 4)
			if err != nil {
				return err
			}
			if nextSize, _ := mp3Frame(candidate[size:]); nextSize > 0 {
				return nil
			}
		}
		reader.Discard(1)
	}
	return errors.New("no MP3 frame boundary within the first 64 KiB")
}

func readMP3Chunk(reader *bufio.Reader) ([]byte, error) {
	chunk := make([]byte, 0, 4096)
	for duration := time.Duration(0); duration < chunkDuration; {
		header, err := reader.Peek(4)
		if err != nil {
			return nil, err
		}
		size, frameDuration := mp3Frame(header)
		if size == 0 {
			return nil, errors.New("invalid MP3 frame header")
		}
		frame, err := reader.Peek(size)
		if err != nil {
			return nil, err
		}
		chunk = append(chunk, frame...)
		reader.Discard(size)
		duration += frameDuration
	}
	return chunk, nil
}

type liveNowPlaying struct {
	Mode        string     `json:"mode"`
	Status      string     `json:"status"`
	StationName string     `json:"stationName,omitempty"`
	StartedAt   *time.Time `json:"startedAt,omitempty"`
	ServerTime  time.Time  `json:"serverTime"`
}

func (u *Upstream) serveNowPlaying(w http.ResponseWriter, _ *http.Request) {
	u.mu.Lock()
	playing := liveNowPlaying{Mode: "live", Status: u.status, ServerTime: time.Now().UTC()}
	if u.session != nil {
		playing.StationName = u.session.stationName
		startedAt := u.session.startedAt.UTC()
		playing.StartedAt = &startedAt
	}
	u.mu.Unlock()
	writeNowPlaying(w, playing)
}

func (u *Upstream) serveStream(w http.ResponseWriter, req *http.Request) {
	u.mu.Lock()
	session := u.session
	if session == nil {
		u.mu.Unlock()
		w.Header().Set("Cache-Control", "no-store")
		http.Error(w, "Live stream is currently unavailable", http.StatusServiceUnavailable)
		return
	}
	cursor := session.next - 1
	u.mu.Unlock()

	setStreamHeaders(w)
	if req.Method == http.MethodHead {
		return
	}
	controller := http.NewResponseController(w)
	for req.Context().Err() == nil {
		u.mu.Lock()
		if session != u.session || session.next-cursor > liveBufferChunks {
			u.mu.Unlock()
			return
		}
		if cursor == session.next {
			changed := u.changed
			u.mu.Unlock()
			select {
			case <-req.Context().Done():
				return
			case <-changed:
				continue
			}
		}
		chunk := session.chunks[cursor%liveBufferChunks]
		u.mu.Unlock()

		if err := writeStreamChunk(w, controller, chunk, time.Now().Add(streamWriteLimit)); err != nil {
			return
		}
		cursor++
	}
}
