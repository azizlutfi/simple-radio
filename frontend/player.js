"use strict";

const element = (id) => document.getElementById(id);
const audio = element("audio");
const playButton = element("play");
const volume = element("volume");
const mute = element("mute");
const statusText = element("status");
const messageText = element("message");
const timeline = element("timeline");
const progress = element("progress");
const audioError = "Audio couldn't play. Try again in a moment.";
const seekToleranceSeconds = 0.35;
const seekCooldownMs = 2000;

function streamURL() {
    const local = location.protocol === "file:" || ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
    const fallback = new URL(local ? "http://127.0.0.1:8448/" : location.origin);
    const configured = document.querySelector('meta[name="radio-api-base"]').content.trim();
    if (!configured) return fallback;

    let url;
    try {
        url = new URL(configured);
    } catch {
        return fallback;
    }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
        return fallback;
    }
    if (!url.pathname.endsWith("/")) url.pathname += "/";
    return url;
}

const server = streamURL();
let refreshing = false;
let trackPosition;
let sourceStatus = "Checking station";
let sourceOnline = false;
let playlistReconnecting = false;
let playback = "idle";
let playbackMessage = "";
let playAttempt = 0;
let station;
let playlistPlayback;

function announceStatus() {
    const playingLabels = {
        loading: "Connecting",
        buffering: "Buffering",
        playing: "Playing",
    };
    const label = playlistReconnecting ? "Reconnecting" : (playingLabels[playback] ?? sourceStatus);
    const state = playlistReconnecting ? "reconnecting" : playback;
    const message = playlistReconnecting && playback !== "playing" ? audioError : playbackMessage;
    if (statusText.textContent !== label) statusText.textContent = label;
    statusText.parentElement.dataset.state = sourceOnline && state === "idle" ? "available" : state;
    if (messageText.textContent !== message) messageText.textContent = message;

    playButton.dataset.state = playback;
    playButton.setAttribute("aria-label", playback === "idle" ? "Play radio" : "Pause radio");
}

function formatTime(inMilliseconds) {
    const seconds = Math.floor(inMilliseconds / 1000);
    return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

function broadcastPosition(timing) {
    return Math.min(timing.duration, timing.position + performance.now() - timing.measuredAt);
}

function updatePosition() {
    if (!trackPosition) return;
    const elapsed = broadcastPosition(trackPosition);
    progress.value = elapsed;
    element("elapsed").textContent = formatTime(elapsed);
}

function renderSource(playing, roundTrip) {
    const playlist = playing?.mode === "playlist";
    const live = playing?.mode === "live";
    const wasOnline = sourceOnline;
    sourceOnline = playlist || playing?.status === "on_air";
    if (sourceOnline) {
        sourceStatus = "Ready to listen";
        if (!wasOnline) playbackMessage = "";
    } else if (live) {
        sourceStatus = playing.status === "reconnecting" ? "Reconnecting to the live feed" : "Waiting for the live feed";
    } else {
        sourceStatus = "Station unavailable";
    }

    if (playlist || live) {
        element("shelf-title").textContent = live ? "Now Playing" : "Up Next";
    }
    element("track-title").textContent = playing?.title || playing?.stationName || (live ? "Live radio" : "Lo-fi radio");
    element("track-label").hidden = !playlist || !playing.title;
    const details = [playing?.artist, playing?.album].filter(Boolean).join(" · ");
    element("track-details").textContent = details;
    element("track-details").hidden = !details;
    element("music-credit").hidden = live;
    trackPosition = playlist && Number.isFinite(playing.positionMs) && Number.isFinite(playing.durationMs) && playing.durationMs > 0 ? {
        duration: playing.durationMs,
        position: Math.max(0, playing.positionMs + roundTrip / 2),
        measuredAt: performance.now(),
    } : undefined;
    timeline.hidden = !trackPosition;
    if (trackPosition) {
        progress.max = trackPosition.duration;
        element("duration").textContent = formatTime(trackPosition.duration);
        updatePosition();
    }
    announceStatus();
    updateStation(playing);
}

async function refreshSource() {
    if (refreshing) return;
    refreshing = true;
    const request = new AbortController();
    const started = performance.now();
    const timeout = setTimeout(() => request.abort(), 4500);
    try {
        const response = await fetch(new URL("api/now-playing", server), {
            cache: "no-store",
            signal: request.signal,
        });
        if (!response.ok) throw new Error("Metadata unavailable");
        const playing = await response.json();
        playlistReconnecting = false;
        renderSource(playing, performance.now() - started);
    } catch {
        sourceOnline = false;
        playlistReconnecting = station?.mode === "playlist";
        if (!playlistReconnecting || broadcastPosition(station.timing) >= station.timing.duration) {
            renderSource(null, 0);
        } else {
            // Keep the current track on screen while its buffered audio plays.
            announceStatus();
        }
    } finally {
        clearTimeout(timeout);
        refreshing = false;
    }
}

function clearPlaylistPlayback() {
    clearTimeout(playlistPlayback?.timeout);
    clearTimeout(playlistPlayback?.rollover);
    playlistPlayback = undefined;
}

function stopAudio(message = "") {
    playAttempt++;
    playback = "idle";
    clearPlaylistPlayback();
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    playbackMessage = message;
    announceStatus();
    if (message) refreshSource();
}

function announceConnecting() {
    if (playlistPlayback) {
        clearTimeout(playlistPlayback.timeout);
        playlistPlayback.timeout = setTimeout(() => stopAudio("The audio took too long to start. Try playing again."), 20000);
    }
    playback = "loading";
    announceStatus();
}

async function playAudio(url, position) {
    const attempt = ++playAttempt;
    announceConnecting();
    audio.src = url.href;
    try {
        if (position !== undefined) audio.currentTime = position / 1000;
        await audio.play();
    } catch {
        if (playAttempt === attempt) stopAudio(audioError);
    }
}

function updateStation(playing) {
    if (playing?.mode === "live") {
        station = { mode: "live" };
    } else if (trackPosition && playing.trackUrl) {
        let url;
        try {
            url = new URL(playing.trackUrl, server);
        } catch {
            return;
        }
        if (url.origin !== server.origin || url.username || url.password) return;
        station = { mode: "playlist", url, key: `${url.href} ${playing.startedAt}`, timing: trackPosition };
    } else {
        return;
    }
    if (playlistPlayback) playStation();
}

function playStation() {
    if (!station) return false;
    if (station.mode === "live") {
        clearPlaylistPlayback();
        playAudio(server);
        return true;
    }

    const { key, timing, url } = station;
    const position = broadcastPosition(timing);
    clearTimeout(playlistPlayback.rollover);
    if (position >= timing.duration) return false;

    // Fetch after the predicted boundary so the response can identify the next track.
    playlistPlayback.rollover = setTimeout(refreshSource, timing.duration - position + 100);
    if (playlistPlayback.key === key) {
        syncPlaylistAudio();
        return false;
    }

    playlistPlayback.key = key;
    playlistPlayback.lastSeekAt = -Infinity;
    playAudio(url, position);
    return true;
}

function syncPlaylistAudio() {
    if (!playlistPlayback || station?.mode !== "playlist" || playlistPlayback.key !== station.key ||
        audio.paused || audio.ended || audio.seeking || audio.readyState < HTMLMediaElement.HAVE_METADATA) return;

    const position = broadcastPosition(station.timing);
    const target = position / 1000;
    const now = performance.now();
    if (position >= station.timing.duration || target >= audio.duration ||
        Math.abs(audio.currentTime - target) < seekToleranceSeconds || now - playlistPlayback.lastSeekAt < seekCooldownMs) return;

    // Seeking can buffer again, so leave time for a correction to take effect.
    playlistPlayback.lastSeekAt = now;
    audio.currentTime = target;
}

playButton.addEventListener("click", () => {
    if (playback !== "idle") {
        stopAudio();
        return;
    }

    playbackMessage = "";
    if (station?.mode !== "live") {
        playlistPlayback = {};
        if (!playStation()) announceConnecting();
        refreshSource();
        return;
    }
    playAudio(server);
});

audio.addEventListener("loadedmetadata", syncPlaylistAudio);

audio.addEventListener("playing", () => {
    if (playback === "idle") return;
    clearTimeout(playlistPlayback?.timeout);
    syncPlaylistAudio();
    playback = "playing";
    announceStatus();
});

audio.addEventListener("waiting", () => {
    if (playback !== "playing") return;
    playback = "buffering";
    announceStatus();
});

audio.addEventListener("pause", () => {
    if (playlistPlayback && playback === "loading") return;
    if (playback !== "idle" && audio.paused && !audio.ended) stopAudio();
});

audio.addEventListener("ended", () => {
    if (playback === "idle") return;
    if (playlistPlayback) {
        announceConnecting();
        refreshSource();
        return;
    }
    stopAudio("The stream ended. Play the radio to reconnect.");
});

audio.addEventListener("error", () => {
    if (playback !== "idle") stopAudio(audioError);
});

audio.volume = Number(volume.value) / 100;
volume.addEventListener("input", () => {
    audio.volume = Number(volume.value) / 100;
    audio.muted = audio.volume === 0;
});
mute.addEventListener("click", () => {
    audio.muted = !audio.muted;
});
audio.addEventListener("volumechange", () => {
    volume.value = Math.round(audio.volume * 100);
    mute.setAttribute("aria-pressed", String(audio.muted));
});

refreshSource();
setInterval(() => {
    if (!document.hidden || playlistPlayback) refreshSource();
}, 5000);
setInterval(updatePosition, 500);
document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refreshSource();
});
