package app

import (
	"bytes"
	"encoding/json"
	"net/http"
	"path/filepath"
	"strconv"
	"time"
)

func (r *Radio) Handler() http.Handler {
	return radioHandler(r.serveStream, r.serveNowPlaying, r.serveTrack, r.serveUpNext)
}

func radioHandler(stream, nowPlaying, track, upNext http.HandlerFunc) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Write([]byte("ok\n"))
	})
	mux.HandleFunc("GET /{$}", stream)
	mux.HandleFunc("GET /api/now-playing", nowPlaying)
	if track != nil {
		mux.HandleFunc("GET /api/tracks/{id}", track)
	}
	if upNext != nil {
		mux.HandleFunc("GET /api/up-next", upNext)
	}
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Expose-Headers", "Accept-Ranges, Content-Range")
		mux.ServeHTTP(w, req)
	})
}

type nowPlaying struct {
	Mode       string    `json:"mode"`
	TrackID    int       `json:"trackId"`
	TrackURL   string    `json:"trackUrl"`
	Title      string    `json:"title"`
	Artist     string    `json:"artist"`
	Album      string    `json:"album"`
	StartedAt  time.Time `json:"startedAt"`
	ServerTime time.Time `json:"serverTime"`
	DurationMS int64     `json:"durationMs"`
	PositionMS int64     `json:"positionMs"`
}

func (r *Radio) serveNowPlaying(w http.ResponseWriter, _ *http.Request) {
	now := time.Now()
	current := r.playbackAt(now)
	track := r.tracks[current.trackIndex]
	id := current.trackIndex + 1
	writeNowPlaying(w, nowPlaying{
		Mode:       "playlist",
		TrackID:    id,
		TrackURL:   "/api/tracks/" + strconv.Itoa(id),
		Title:      track.Title,
		Artist:     track.Artist,
		Album:      track.Album,
		StartedAt:  current.startedAt.UTC(),
		ServerTime: now.UTC(),
		DurationMS: track.duration.Milliseconds(),
		PositionMS: now.Sub(current.startedAt).Milliseconds(),
	})
}

const upNextLimit = 3

type queuedTrack struct {
	Title  string `json:"title"`
	Artist string `json:"artist"`
	Album  string `json:"album"`
}

// serveUpNext lists the tracks after the current one, wrapping around the
// playlist without repeating the current track.
func (r *Radio) serveUpNext(w http.ResponseWriter, _ *http.Request) {
	current := r.playbackAt(time.Now()).trackIndex
	queue := []queuedTrack{}
	for step := 1; step < len(r.tracks) && step <= upNextLimit; step++ {
		track := r.tracks[(current+step)%len(r.tracks)]
		queue = append(queue, queuedTrack{Title: track.Title, Artist: track.Artist, Album: track.Album})
	}
	writeNowPlaying(w, queue)
}

func writeNowPlaying(w http.ResponseWriter, playing any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(playing)
}

func (r *Radio) serveTrack(w http.ResponseWriter, req *http.Request) {
	id, err := strconv.Atoi(req.PathValue("id"))
	if err != nil || id < 1 || id > len(r.tracks) {
		http.NotFound(w, req)
		return
	}
	track := r.tracks[id-1]
	w.Header().Set("Content-Type", "audio/mpeg")
	http.ServeContent(w, req, filepath.Base(track.FilePath), time.Time{}, bytes.NewReader(track.data))
}

const streamWriteLimit = time.Second

func setStreamHeaders(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "audio/mpeg")
	w.Header().Set("Cache-Control", "no-store")
}

func writeStreamChunk(w http.ResponseWriter, controller *http.ResponseController, data []byte, deadline time.Time) error {
	if err := controller.SetWriteDeadline(deadline); err != nil {
		return err
	}
	if _, err := w.Write(data); err != nil {
		return err
	}
	return controller.Flush()
}

func (r *Radio) serveStream(w http.ResponseWriter, req *http.Request) {
	setStreamHeaders(w)
	if req.Method == http.MethodHead {
		return
	}

	cursor := r.cursorAt(time.Now())
	chunk, sendAt := cursor.chunk(r)
	timer := time.NewTimer(time.Until(sendAt))
	defer timer.Stop()

	controller := http.NewResponseController(w)
	for {
		select {
		case <-req.Context().Done():
			return
		case <-timer.C:
		}

		// Bound lag on this socket without holding up any other listeners.
		deadline := sendAt.Add(streamWriteLimit)
		if !time.Now().Before(deadline) || writeStreamChunk(w, controller, chunk.data, deadline) != nil {
			return
		}

		cursor.advance(r)
		chunk, sendAt = cursor.chunk(r)
		timer.Reset(time.Until(sendAt))
	}
}
