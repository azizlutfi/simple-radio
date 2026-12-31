"use strict";

// Visual layer only. It watches what player.js puts on the page and drives the
// device around it. Cover art is generated from each track's text, so new
// tracks need no artwork or code changes.
(() => {
    const $ = (id) => document.getElementById(id);
    const audio = $("audio");
    const play = $("play");
    const volume = $("volume");
    const title = $("track-title");
    const details = $("track-details");
    const device = $("device");
    const still = matchMedia("(prefers-reduced-motion: reduce)");

    function random(text) {
        let seed = 2166136261;
        for (const char of text) seed = Math.imul(seed ^ char.codePointAt(0), 16777619);
        return () => {
            seed = seed + 0x6d2b79f5 | 0;
            let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
            t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
            return ((t ^ t >>> 14) >>> 0) / 4294967296;
        };
    }

    // A 32x32 pixel landscape: sky, sun and one of three horizons.
    function paintCover(canvas, text) {
        const next = random(text);
        const hue = (320 + Math.floor(next() * 80)) % 360; // warm: plum to gold
        const ctx = canvas.getContext("2d");
        const block = (x, y, w, h, color) => {
            ctx.fillStyle = color;
            ctx.fillRect(x, y, w, h);
        };
        for (let y = 0; y < 32; y++) {
            for (let x = 0; x < 32; x++) {
                const shade = y / 32 + (next() < .5 && (x + y) % 2 ? .12 : 0);
                block(x, y, 1, 1, `hsl(${(hue + Math.floor(shade * 4) * 12) % 360} 75% ${38 + Math.floor(shade * 4) * 11}%)`);
            }
        }
        const sunX = 7 + Math.floor(next() * 18);
        const sunY = 6 + Math.floor(next() * 9);
        const radius = 3 + Math.floor(next() * 4);
        for (let y = -radius; y <= radius; y++) {
            const half = Math.floor(Math.sqrt(radius * radius - y * y));
            block(sunX - half, sunY + y, half * 2 + 1, 1, "#ffe2a8");
        }
        const horizon = Math.floor(next() * 3);
        const dark = `hsl(${(hue + 340) % 360} 55% 18%)`;
        let height = 8 + next() * 6;
        for (let x = 0; x < 32; x++) {
            if (horizon === 0) { // hills
                height = Math.max(4, Math.min(16, height + (next() - .5) * 3));
                block(x, 32 - height, 1, height, dark);
            } else if (horizon === 1 && x % 4 === 0) { // city
                const tall = 5 + Math.floor(next() * 13);
                block(x, 32 - tall, 3, tall, dark);
                for (let y = 34 - tall; y < 31; y += 3) if (next() < .6) block(x + 1, y, 1, 1, "#ffe9a3");
            } else if (horizon === 2) { // sea
                block(x, 22, 1, 10, dark);
                for (let y = 23; y < 32; y += 2) if ((x + y * 3) % 7 < 2) block(x, y, 1, 1, `hsl(${hue} 80% 70%)`);
            }
        }
    }

    function card({ title: name, artist, album }) {
        const item = document.createElement("article");
        item.className = "card";
        const cover = document.createElement("canvas");
        cover.className = "cover";
        cover.width = cover.height = 32;
        cover.setAttribute("aria-hidden", "true");
        paintCover(cover, `${name} ${[artist, album].filter(Boolean).join(" · ")}`);
        const heading = document.createElement("h3");
        heading.textContent = name;
        const by = document.createElement("p");
        by.textContent = artist || "";
        item.append(cover, heading, by);
        return item;
    }

    let shown = "";
    let request = 0;
    async function changeTrack() {
        const key = `${title.textContent} ${details.textContent}`;
        if (key === shown) return;
        shown = key;
        paintCover($("cover"), key);
        paintCover($("vinyl-cover"), key);
        const latest = ++request;
        let queue = [];
        try {
            // `server` is the API base player.js resolved.
            const response = await fetch(new URL("api/up-next", server), { cache: "no-store" });
            if (response.ok) queue = await response.json();
        } catch {
            // Live feeds and older servers have no queue: show the current track.
        }
        if (latest === request) $("queue").replaceChildren(...queue.map(card));
    }

    const observer = new MutationObserver(changeTrack);
    observer.observe(title, { childList: true });
    observer.observe(details, { childList: true });
    changeTrack();

    // The Power key stays in while player.js is tuned in.
    const idle = () => !play.dataset.state || play.dataset.state === "idle";
    function showState() {
        $("power").setAttribute("aria-pressed", String(!idle()));
        document.body.toggleAttribute("data-playing", play.dataset.state === "playing");
    }
    new MutationObserver(showState).observe(play, { attributes: true });
    $("power").addEventListener("click", () => play.click());

    // Sounds are synthesized, so there are no audio files to load.
    let sound, noise;
    function burst({ from, to = from, length, level, q = 1, type = "bandpass", attack = .002 }) {
        // The Mute key silences these too. A dial at zero still thuds.
        if (audio.muted && Number(volume.value) > 0) return;
        const Context = window.AudioContext || window.webkitAudioContext;
        if (!Context) return;
        if (!sound) {
            sound = new Context();
            noise = sound.createBuffer(1, sound.sampleRate, sound.sampleRate);
            const data = noise.getChannelData(0);
            for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
        }
        if (sound.state === "suspended") sound.resume();
        const now = sound.currentTime;
        const source = sound.createBufferSource();
        const filter = sound.createBiquadFilter();
        const gain = sound.createGain();
        source.buffer = noise;
        filter.type = type;
        filter.Q.value = q;
        filter.frequency.setValueAtTime(from, now);
        filter.frequency.exponentialRampToValueAtTime(to, now + length);
        gain.gain.setValueAtTime(.0001, now);
        gain.gain.exponentialRampToValueAtTime(level * (.25 + .75 * Number(volume.value) / 100), now + attack);
        gain.gain.exponentialRampToValueAtTime(.0001, now + length);
        source.connect(filter).connect(gain).connect(sound.destination);
        source.start(now, Math.random() * .5, length);
    }
    const sounds = {
        down() {
            burst({ from: 2600, length: .03, level: .5, q: 1.5 });
            burst({ from: 240, length: .08, level: 1, q: 5 });
        },
        up: () => burst({ from: 3600, length: .025, level: .25, q: 2 }),
        tick: () => burst({ from: 4200, length: .014, level: .3, q: 6 }),
        thud: () => burst({ from: 160, length: .11, level: 1.2, q: 6 }),
        flip: () => burst({ from: 300, to: 1800, length: .34, level: .35, q: .8, attack: .12 }),
    };

    // Damped springs move the casing and dial. The loop stops once all rest.
    const spring = (stiffness, damping) => ({ at: 0, speed: 0, to: 0, stiffness, damping });
    const turn = spring(80, 16);
    const tiltX = spring(220, 22);
    const tiltY = spring(220, 22);
    const bump = spring(400, 22);
    let swipe;
    let frame;
    let last;

    function draw() {
        const edgeOn = Math.sin(turn.at * Math.PI / 180) ** 2;
        // Look from below at rest, and from the middle while it turns.
        const low = 1 - edgeOn;
        device.parentElement.style.perspectiveOrigin = `50% calc(${50 + 50 * low}% + ${25 * low}rem)`;
        device.style.transform = `translateZ(${-12 * edgeOn}em) rotateX(${tiltX.at}deg) rotateY(${tiltY.at}deg) rotateY(${turn.at}deg)`;
        knob.style.setProperty("--bump", `${bump.at}deg`);
        // The floor shadow narrows as the casing turns side-on.
        device.parentElement.style.setProperty("--narrow", 1 - .7 * edgeOn);
    }
    function step(now) {
        // The first frame can be stamped before `last`: never step backwards.
        const dt = Math.max(0, Math.min(.032, (now - last) / 1000));
        last = now;
        let moving = false;
        for (const s of [turn, tiltX, tiltY, bump]) {
            if (s === turn && swipe?.dragging) continue;
            s.speed += (s.stiffness * (s.to - s.at) - s.damping * s.speed) * dt;
            s.at += s.speed * dt;
            if (Math.abs(s.to - s.at) < .05 && Math.abs(s.speed) < .5) {
                s.at = s.to;
                s.speed = 0;
            } else {
                moving = true;
            }
        }
        draw();
        frame = moving ? requestAnimationFrame(step) : undefined;
    }
    function animate() {
        if (frame !== undefined) return;
        last = performance.now();
        frame = requestAnimationFrame(step);
    }

    const knob = $("knob");
    let level = Number(volume.value); // unrounded, so slow movements add up
    function showVolume() {
        knob.style.setProperty("--level", volume.value);
        $("volume-readout").textContent = volume.value;
    }
    function setVolume(value) {
        const next = Math.max(0, Math.min(100, value));
        level = next;
        if (Math.round(next) === Number(volume.value)) return;
        volume.value = Math.round(next);
        volume.dispatchEvent(new Event("input"));
    }
    let heardValue = Number(volume.value);
    volume.addEventListener("input", () => {
        const value = Number(volume.value);
        if (value !== heardValue && (value === 0 || value === 100)) sounds.thud();
        else if (Math.floor(value / 4) !== Math.floor(heardValue / 4)) sounds.tick();
        heardValue = value;
        if (Math.round(level) !== value) level = value;
        showVolume();
    });
    audio.addEventListener("volumechange", () => {
        heardValue = Number(volume.value);
        showVolume();
    });
    showVolume();

    // The pointer line aims at the cursor. The gap at the bottom is a stop:
    // crossing it holds that end until the cursor comes back round.
    let turning;
    function aim(event) {
        const x = event.clientX - turning.cx;
        const y = event.clientY - turning.cy;
        if (Math.hypot(x, y) < turning.dead) return; // no clear direction
        const angle = Math.atan2(x, -y) * 180 / Math.PI; // 0 is straight up
        const { last } = turning;
        if (last !== undefined && Math.abs(angle - last) > 180) {
            const side = Math.sign(angle);
            if (!turning.held) turning.held = Math.sign(last);
            else if (side === turning.held) turning.held = 0;
            if (turning.held && !still.matches) {
                bump.speed += turning.held * 140;
                animate();
            }
        }
        turning.last = angle;
        setVolume(turning.held ? 50 + turning.held * 50 : 50 + angle / 2.7);
    }
    knob.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) return;
        const box = knob.getBoundingClientRect();
        turning = { cx: box.x + box.width / 2, cy: box.y + box.height / 2, dead: box.width * .1, held: 0 };
        knob.setPointerCapture(event.pointerId);
        aim(event);
    });
    knob.addEventListener("pointermove", (event) => { if (turning) aim(event); });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) knob.addEventListener(type, () => { turning = undefined; });
    // Proportional, so a touchpad's stream of small scrolls doesn't race.
    knob.addEventListener("wheel", (event) => {
        event.preventDefault();
        const pixels = event.deltaY * (event.deltaMode ? 30 : 1);
        if (Math.round(level) !== Number(volume.value)) level = Number(volume.value);
        setVolume(level - Math.max(-5, Math.min(5, pixels / 20)));
    }, { passive: false });

    // Keys sink while held, and the casing gives way on that side.
    let held;
    function press(key) {
        release();
        held = key;
        key.classList.add("down");
        sounds.down();
        if (still.matches || !device.contains(key)) return;
        const box = device.getBoundingClientRect();
        const at = key.getBoundingClientRect();
        const x = (at.x + at.width / 2 - box.x) / box.width - .5;
        const y = (at.y + at.height / 2 - box.y) / box.height - .5;
        const facing = turns % 2 ? -1 : 1;
        tiltY.speed += x * 90;
        tiltX.speed -= y * 90 * facing;
        animate();
    }
    function release() {
        if (!held) return;
        held.classList.remove("down");
        held = undefined;
        sounds.up();
    }
    function tap(key) {
        press(key);
        setTimeout(() => { if (held === key) release(); }, 120);
    }
    // Each tab is a small solid block, with its icon on both sides.
    for (const tab of document.querySelectorAll(".nub")) {
        const icon = tab.querySelector("svg");
        const side = (name, child) => {
            const face = document.createElement("span");
            face.className = name;
            if (child) face.append(child);
            return face;
        };
        tab.replaceChildren(side("end left"), side("end right"), side("top"), side("rear", icon?.cloneNode(true)), side("fore", icon));
    }

    for (const key of document.querySelectorAll(".nub, .round")) {
        key.addEventListener("pointerdown", (event) => {
            if (event.button !== 0) return;
            // The casing moves under the press: keep the click on this key.
            key.setPointerCapture(event.pointerId);
            press(key);
        });
        // Keyboard activation sends a click with no pointer behind it.
        key.addEventListener("click", (event) => { if (event.detail === 0) tap(key); });
    }
    addEventListener("pointerup", release);
    addEventListener("pointercancel", release);

    let turns = 0;
    function setTurns(next) {
        if (next !== turns) sounds.flip();
        turns = next;
        const backUp = turns % 2 !== 0;
        turn.to = turns * 180;
        if (still.matches) turn.at = turn.to;
        $("front").inert = backUp;
        $("back").inert = !backUp;
        animate();
    }
    const flip = () => setTurns(turns + 1);
    $("flip").addEventListener("click", flip);
    $("flip-back").addEventListener("click", flip);

    // A sideways drag on the casing turns it, and a flick carries it over.
    device.addEventListener("pointerdown", (event) => {
        if (event.button !== 0 || event.target.closest("button, .dial, .shelf")) return;
        swipe = { x: event.clientX, from: turn.at, time: event.timeStamp, speed: 0, dragging: true };
    });
    addEventListener("pointermove", (event) => {
        if (!swipe) return;
        // The release can get lost, e.g. to a screenshot tool: settle anyway.
        if (!(event.buttons & 1)) return letGo(event);
        const next = swipe.from + (event.clientX - swipe.x) / device.offsetWidth * 220;
        const seconds = Math.max(8, event.timeStamp - swipe.time) / 1000;
        swipe.speed = (next - turn.at) / seconds;
        swipe.time = event.timeStamp;
        turn.at = next;
        turn.speed = 0;
        animate();
    });
    function letGo(event) {
        if (!swipe) return;
        const speed = event.timeStamp - swipe.time < 80 ? Math.max(-900, Math.min(900, swipe.speed)) : 0;
        swipe = undefined;
        turn.speed = still.matches ? 0 : speed;
        const landing = Math.round((turn.at + speed * .18) / 180);
        setTurns(Math.max(turns - 1, Math.min(turns + 1, landing)));
    }
    addEventListener("pointerup", letGo);
    addEventListener("pointercancel", letGo);
    addEventListener("blur", letGo);

    // Side walls follow the rounded outline, so the casing stays solid edge-on.
    function buildSides() {
        const size = parseFloat(getComputedStyle(device).fontSize);
        const width = device.offsetWidth / size;
        const height = device.offsetHeight / size;
        const depth = parseFloat(getComputedStyle(device).getPropertyValue("--depth"));
        const radius = 2.2;
        const points = [];
        const corners = [[width - radius, radius], [width - radius, height - radius], [radius, height - radius], [radius, radius]];
        corners.forEach(([x, y], corner) => {
            for (let i = 0; i <= 16; i++) {
                const angle = (corner - 1 + i / 16) * Math.PI / 2;
                points.push([x + radius * Math.cos(angle), y + radius * Math.sin(angle)]);
            }
        });
        // The straight top edge (the last corner to the first) is never seen
        // from below, and Chrome paints it over the tabs, so it has no wall.
        $("slabs").replaceChildren(...points.slice(0, -1).map(([x, y], i) => {
            const [nextX, nextY] = points[i + 1];
            const angle = Math.atan2(nextY - y, nextX - x);
            const length = Math.hypot(nextX - x, nextY - y) + .14;
            const light = -.6 * Math.sin(angle) + .8 * Math.cos(angle); // from the top left
            const wall = document.createElement("i");
            Object.assign(wall.style, {
                left: `calc(${(x + nextX) / 2 - depth}em - 2px)`,
                top: `${(y + nextY) / 2 - length / 2}em`,
                width: `calc(${depth * 2}em + 4px)`,
                height: `${length}em`,
                transform: `rotateZ(${angle - Math.PI / 2}rad) rotateY(90deg)`,
                backgroundColor: `hsl(216 46% ${(24 + 10 * light).toFixed(1)}%)`,
            });
            return wall;
        }));
    }
    buildSides();
    matchMedia("(max-width: 40rem)").addEventListener("change", buildSides);
    draw();

    function tick() {
        $("clock").textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    }
    tick();
    setInterval(tick, 10000);

    document.addEventListener("keydown", (event) => {
        if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || event.target.closest("button, a, input, .shelf")) return;
        const key = event.key.toLowerCase();
        if (key === " ") {
            event.preventDefault();
            tap($("power"));
            play.click();
        } else if (key === "m") {
            $("mute").click();
        } else if (key === "f") {
            tap($("flip"));
            flip();
        }
    });
})();
