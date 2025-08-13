/* Text-only globe driven by phone tilt using VanillaTilt (sensor), with
   DeviceOrientation/DeviceMotion fallback. No auto animation.
   - Horizontal scroll only (left/right tilt => left/right motion)
   - Subtle elastic easing on speed (spring-based)
   - Long-press (~600ms) to recalibrate neutral
*/

(() => {
  // ---------- CONFIG ----------
  const BASE_SPEED_PX_PER_SEC = 315; // current sensitivity
  const MAX_TILT_FROM_LIB = 40;      // match VanillaTilt's tilt range
  const DEADZONE_DEG = 0.6;          // small dead-zone
  const FILTER_TILT = 0.9;           // smoothing for tilt signal (keep)
  // Elastic spring params (subtle bounce; raise freq or lower zeta for more)
  const SPRING_FREQ_HZ = 1.6;        // natural frequency (Hz)
  const SPRING_ZETA    = 0.85;       // damping ratio (0.7–0.95 = subtle)
  const REVERSE = false;             // flip direction if needed

  // ---------- THREE SETUP ----------
  const canvas = document.getElementById("globe");
  const renderer = new THREE.WebGLRenderer({ antialias: true, canvas, alpha: false });
  renderer.setClearColor(0x000000, 1);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  if (THREE.ColorManagement) renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const radius = 1.2;
  const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 100);
  camera.position.set(0, 0, radius * 3.2);

  // Offscreen texture canvas (white text on black)
  const texCanvas = document.createElement("canvas");
  texCanvas.width = 2048;   // 2:1 equirectangular
  texCanvas.height = 1024;
  const ctx = texCanvas.getContext("2d");
  ctx.textBaseline = "top";

  function randString(n) {
    const a = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    let s = "";
    for (let i = 0; i < n; i++) s += a[(Math.random() * a.length) | 0];
    return s;
  }

  let lines = [];
  function makeLines() {
    lines = [];
    const W = texCanvas.width, H = texCanvas.height;
    const minF = 22, maxF = 42, gap = 10;
    let y = 40;
    while (y < H - 20) {
      const fs = Math.floor(minF + Math.random() * (maxF - minF));
      ctx.font = `bold ${fs}px monospace`;
      const unit = randString(60) + " ";
      const unitW = ctx.measureText(unit).width || 1;
      const offset = Math.random() * unitW;
      lines.push({ y, fs, unit, unitW, offset });
      y += fs + gap;
    }
  }
  makeLines();

  const colorTex = new THREE.CanvasTexture(texCanvas);
  colorTex.colorSpace = THREE.SRGBColorSpace;
  colorTex.anisotropy = renderer.capabilities.getMaxAnisotropy();

  const alphaTex = new THREE.CanvasTexture(texCanvas);
  alphaTex.colorSpace = THREE.NoColorSpace;

  const material = new THREE.MeshBasicMaterial({
    map: colorTex,
    alphaMap: alphaTex,
    transparent: true,
    alphaTest: 0.35,     // hide dark pixels so only letters are visible
    side: THREE.FrontSide
  });

  const sphere = new THREE.Mesh(new THREE.SphereGeometry(radius, 128, 96), material);
  const group = new THREE.Group();
  group.add(sphere);
  scene.add(group);

  // Pointer rotate (no auto-rotate)
  let isDown = false, lastX = 0, lastY = 0, rotX = 0, rotY = 0;
  const minDist = radius * 1.4, maxDist = radius * 6;

  canvas.addEventListener("pointerdown", e => { isDown = true; lastX = e.clientX; lastY = e.clientY; canvas.setPointerCapture(e.pointerId); }, { passive: true });
  canvas.addEventListener("pointerup",   e => { isDown = false; canvas.releasePointerCapture(e.pointerId); }, { passive: true });
  canvas.addEventListener("pointermove", e => {
    if (!isDown) return;
    const dx = (e.clientX - lastX) / 200, dy = (e.clientY - lastY) / 200;
    rotY += dx; rotX += dy;
    const limit = Math.PI / 2 - 0.05;
    rotX = Math.max(-limit, Math.min(limit, rotX));
    lastX = e.clientX; lastY = e.clientY;
  }, { passive: true });

  canvas.addEventListener("wheel", e => {
    e.preventDefault();
    camera.position.z = THREE.MathUtils.clamp(
      camera.position.z + ((e.deltaY > 0 ? 1 : -1) * 0.3),
      minDist, maxDist
    );
  }, { passive: false });

  window.addEventListener("resize", () => {
    const w = innerWidth, h = innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  });

  // ---------- SENSOR (VanillaTilt + Fallback) ----------
  let control = 0;           // normalized [-1, 1]
  let tiltFiltered = 0;      // degrees (internal, filtered)
  let tiltZero = 0;          // neutral baseline (auto-set on first data)
  let gotVT = false;         // got VanillaTilt events?
  let firstSignal = false;

  const sensorEl = document.createElement("div");
  sensorEl.style.position = "fixed";
  sensorEl.style.left = "-9999px";
  sensorEl.style.top = "-9999px";
  sensorEl.style.width = "1px";
  sensorEl.style.height = "1px";
  document.body.appendChild(sensorEl);

  VanillaTilt.init(sensorEl, {
    max: MAX_TILT_FROM_LIB,
    perspective: 800,
    glare: false,
    reverse: false,
    gyroscope: true,
  });

  sensorEl.addEventListener("tiltChange", (ev) => {
    const { tiltX } = ev.detail || {};
    if (typeof tiltX === "number") {
      gotVT = true;
      const degApprox = tiltX;
      tiltFiltered = FILTER_TILT * tiltFiltered + (1 - FILTER_TILT) * degApprox;
      if (!firstSignal) { tiltZero = tiltFiltered; firstSignal = true; }

      let n = (tiltFiltered - tiltZero) / MAX_TILT_FROM_LIB;
      n = THREE.MathUtils.clamp(n, -1, 1);
      const dz = DEADZONE_DEG / MAX_TILT_FROM_LIB;
      const a = Math.abs(n);
      control = (a <= dz) ? 0 : Math.sign(n) * (a - dz) / (1 - dz);
      if (REVERSE) control = -control;
    }
  }, { passive: true });

  // Fallback if VanillaTilt doesn't fire
  function screenAngle() {
    return (screen.orientation && typeof screen.orientation.angle === "number")
      ? screen.orientation.angle
      : (typeof window.orientation === "number" ? (window.orientation || 0) : 0);
  }
  function primaryAxis(beta, gamma) {
    switch (screenAngle()) {
      case 0:   return gamma;
      case 180: return -gamma;
      case 90:  return -beta;
      case -90:
      case 270: return beta;
      default:  return gamma;
    }
  }
  function alternateAxis(beta, gamma) {
    switch (screenAngle()) {
      case 0:   return -beta;
      case 180: return beta;
      case 90:  return gamma;
      case -90:
      case 270: return -gamma;
      default:  return -beta;
    }
  }
  let lastB = 0, lastG = 0;
  function chooseAxis(beta, gamma) {
    const dB = Math.abs(beta - lastB);
    const dG = Math.abs(gamma - lastG);
    lastB = beta; lastG = gamma;
    const prim = primaryAxis(beta, gamma);
    const alt  = alternateAxis(beta, gamma);
    if (Math.abs(prim) < 0.8 && (dB + dG) > 0) {
      if ((dG > dB && Math.abs(alt) >= Math.abs(prim)) || Math.abs(alt) > Math.abs(prim) * 2) {
        return alt;
      }
    }
    return prim;
  }

  window.addEventListener("deviceorientation", (ev) => {
    if (gotVT) return;
    if (typeof ev.beta === "number" && typeof ev.gamma === "number") {
      const v = chooseAxis(ev.beta, ev.gamma);
      tiltFiltered = FILTER_TILT * tiltFiltered + (1 - FILTER_TILT) * v;
      if (!firstSignal) { tiltZero = tiltFiltered; firstSignal = true; }
      let n = THREE.MathUtils.clamp((tiltFiltered - tiltZero) / MAX_TILT_FROM_LIB, -1, 1);
      const dz = DEADZONE_DEG / MAX_TILT_FROM_LIB;
      const a = Math.abs(n);
      control = (a <= dz) ? 0 : Math.sign(n) * (a - dz) / (1 - dz);
      if (REVERSE) control = -control;
    }
  }, true);

  window.addEventListener("devicemotion", (ev) => {
    if (gotVT || firstSignal) return;
    const ag = ev.accelerationIncludingGravity || {};
    let ax = ag.x || 0, ay = ag.y || 0, az = ag.z || 0;
    const ang = (screenAngle() * Math.PI / 180);
    const c = Math.cos(-ang), s = Math.sin(-ang);
    const rx = c * ax - s * ay;
    const estDeg = Math.atan2(rx, -az) * 180 / Math.PI;

    tiltFiltered = FILTER_TILT * tiltFiltered + (1 - FILTER_TILT) * estDeg;
    if (!firstSignal) { tiltZero = tiltFiltered; firstSignal = true; }
    let n = THREE.MathUtils.clamp((tiltFiltered - tiltZero) / MAX_TILT_FROM_LIB, -1, 1);
    const dz = DEADZONE_DEG / MAX_TILT_FROM_LIB;
    const a = Math.abs(n);
    control = (a <= dz) ? 0 : Math.sign(n) * (a - dz) / (1 - dz);
    if (REVERSE) control = -control;
  }, true);

  // Long-press to recalibrate neutral tilt
  let pressTimer = null;
  const startPress = () => { clearTimeout(pressTimer); pressTimer = setTimeout(() => { tiltZero = tiltFiltered; }, 600); };
  const endPress = () => { clearTimeout(pressTimer); };
  canvas.addEventListener("touchstart", startPress, { passive: true });
  canvas.addEventListener("touchend", endPress, { passive: true });
  canvas.addEventListener("mousedown", startPress, { passive: true });
  canvas.addEventListener("mouseup", endPress, { passive: true });

  // ---------- ELASTIC SPEED (spring) ----------
  // We spring the displayed speed toward the target speed.
  // y' = v
  // v' = w^2 (x - y) - 2 zeta w v
  const SPRING_W = 2 * Math.PI * SPRING_FREQ_HZ;
  let speedOut = 0;   // current displayed speed (px/s)
  let speedVel = 0;   // its velocity (px/s^2)

  // ---------- RENDER LOOP ----------
  function drawMovingTexture(dt) {
    const W = texCanvas.width, H = texCanvas.height;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);

    // Target from tilt (no auto motion)
    const targetSpeed = BASE_SPEED_PX_PER_SEC * control;

    // Damped spring toward targetSpeed
    // Semi-implicit (symplectic) Euler for stability
    const w  = SPRING_W;
    const c2 = 2 * SPRING_ZETA * w;
    speedVel += dt * (w * w * (targetSpeed - speedOut) - c2 * speedVel);
    speedOut += dt * speedVel;

    for (const L of lines) {
      L.offset = (L.offset + speedOut * dt) % L.unitW;
      const phase = (L.offset % L.unitW + L.unitW) % L.unitW;

      ctx.font = `bold ${L.fs}px monospace`;
      ctx.fillStyle = "#fff";

      const start = -phase - L.unitW * 2;
      const copies = Math.ceil(W / L.unitW) + 4;
      for (let i = 0; i < copies; i++) {
        ctx.fillText(L.unit, start + i * L.unitW, L.y);
      }
    }
  }

  let lastT = performance.now();
  function animate(now) {
    const dt = Math.min(0.05, (now - lastT) / 1000); lastT = now;

    drawMovingTexture(dt);
    colorTex.needsUpdate = true;
    alphaTex.needsUpdate = true;

    group.rotation.set(rotX, rotY, 0);
    renderer.render(scene, camera);
    requestAnimationFrame(animate);
  }
  requestAnimationFrame(animate);
})();
