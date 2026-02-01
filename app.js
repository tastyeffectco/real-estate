// ─── CONFIG ─────────────────────────────────────────────
const CHECKS = [
  { id: 1,  name: 'Phone Level',      cat: 'stability', desc: 'Tilt < 5deg' },
  { id: 2,  name: 'Hold Steady',      cat: 'stability', desc: 'No shaking' },
  { id: 3,  name: 'Phone Upright',    cat: 'stability', desc: '80-100deg' },
  { id: 4,  name: 'Brightness',       cat: 'lighting',  desc: 'Luminance 60-220' },
  { id: 5,  name: 'Not Overexposed',  cat: 'lighting',  desc: 'Highlights < 10%' },
  { id: 6,  name: 'Even Lighting',    cat: 'lighting',  desc: 'Low variance' },
  { id: 7,  name: 'In Focus',         cat: 'quality',   desc: 'Laplacian > 80' },
  { id: 8,  name: 'No Motion Blur',   cat: 'quality',   desc: 'Frame diff low' },
  { id: 9,  name: 'Ceiling Visible',  cat: 'framing',   desc: 'Top edge' },
  { id: 10, name: 'Floor Visible',    cat: 'framing',   desc: 'Bottom edge' },
  { id: 11, name: 'Left Wall',        cat: 'framing',   desc: 'Left edge' },
  { id: 12, name: 'Right Wall',       cat: 'framing',   desc: 'Right edge' },
  { id: 13, name: 'Corner Count',     cat: 'framing',   desc: '>= 2 edges' },
  { id: 14, name: 'Grid Overlay',     cat: 'guidance',  desc: 'Rule of thirds' },
  { id: 15, name: 'Room Coverage',    cat: 'guidance',  desc: '> 60% filled' },
  { id: 16, name: 'Landscape Mode',   cat: 'guidance',  desc: 'Phone sideways' },
  { id: 17, name: 'Color Balance',    cat: 'lighting',  desc: 'No color cast' },
  { id: 18, name: 'No Backlight',     cat: 'lighting',  desc: 'No bright windows' },
  { id: 19, name: 'No Obstruction',   cat: 'quality',   desc: 'Edges clear' },
  { id: 20, name: 'Lines Straight',   cat: 'framing',   desc: 'Walls vertical' },
  { id: 21, name: 'Shot Tracker',     cat: 'guidance',  desc: 'Unique angles' },
];

const ANALYSIS_W = 320;
const ANALYSIS_H = 240;
const ANALYSIS_INTERVAL = 100; // ms between analyses

// ─── STATE ──────────────────────────────────────────────
let mode = 'menu';           // 'menu' | 'single' | 'full'
let activeChecks = [];       // array of check ids
let stream = null;
let animFrameId = null;
let lastAnalysisTime = 0;
let prevGrayFrame = null;    // for motion blur detection
let capturedAngles = [];     // compass headings of captured shots

// Orientation state
let orientation = { alpha: 0, beta: 90, gamma: 0 };
let motion = { x: 0, y: 0, z: 0 };
let steadyStart = 0;
let isSteady = false;

// Results
let results = {};  // { [checkId]: { status: 'pass'|'warn'|'fail'|'checking', value: string } }

// ─── DOM REFS ───────────────────────────────────────────
const menuScreen = document.getElementById('menu-screen');
const cameraScreen = document.getElementById('camera-screen');
const video = document.getElementById('camera-video');
const overlayCanvas = document.getElementById('overlay-canvas');
const analysisCanvas = document.getElementById('analysis-canvas');
const overlayCtx = overlayCanvas.getContext('2d');
const analysisCtx = analysisCanvas.getContext('2d');
const statusList = document.getElementById('status-list');
const btnBack = document.getElementById('btn-back');
const btnCapture = document.getElementById('btn-capture');
const btnFullCheck = document.getElementById('btn-full-check');

analysisCanvas.width = ANALYSIS_W;
analysisCanvas.height = ANALYSIS_H;

// ─── EVENT LISTENERS ────────────────────────────────────
btnFullCheck.addEventListener('click', () => openCamera('full'));
btnBack.addEventListener('click', goBack);
btnCapture.addEventListener('click', capturePhoto);

document.querySelectorAll('.check-card').forEach(card => {
  card.addEventListener('click', () => {
    const id = parseInt(card.dataset.check, 10);
    openCamera('single', id);
  });
});

// Device orientation / motion
function initSensors() {
  if (typeof DeviceOrientationEvent !== 'undefined' &&
      typeof DeviceOrientationEvent.requestPermission === 'function') {
    DeviceOrientationEvent.requestPermission().then(state => {
      if (state === 'granted') bindSensors();
    }).catch(() => {});
  } else {
    bindSensors();
  }
}

function bindSensors() {
  window.addEventListener('deviceorientation', e => {
    orientation.alpha = e.alpha || 0;
    orientation.beta = e.beta || 90;
    orientation.gamma = e.gamma || 0;
  });
  window.addEventListener('devicemotion', e => {
    const a = e.accelerationIncludingGravity || {};
    motion.x = a.x || 0;
    motion.y = a.y || 0;
    motion.z = a.z || 0;

    const mag = Math.sqrt(motion.x ** 2 + motion.y ** 2 + motion.z ** 2);
    const diff = Math.abs(mag - 9.81);
    if (diff < 0.5) {
      if (!steadyStart) steadyStart = Date.now();
      isSteady = (Date.now() - steadyStart) > 500;
    } else {
      steadyStart = 0;
      isSteady = false;
    }
  });
}

// ─── CAMERA ─────────────────────────────────────────────
async function startCamera() {
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }
    });
    video.srcObject = stream;
    await video.play();
    initSensors();
    resizeOverlay();
    startAnalysisLoop();
  } catch (err) {
    alert('Camera access denied or unavailable: ' + err.message);
    goBack();
  }
}

function stopCamera() {
  if (animFrameId) cancelAnimationFrame(animFrameId);
  animFrameId = null;
  if (stream) {
    stream.getTracks().forEach(t => t.stop());
    stream = null;
  }
  video.srcObject = null;
  prevGrayFrame = null;
}

function resizeOverlay() {
  overlayCanvas.width = video.videoWidth || video.clientWidth;
  overlayCanvas.height = video.videoHeight || video.clientHeight;
}

// ─── NAVIGATION ─────────────────────────────────────────
function openCamera(m, checkId) {
  mode = m;
  if (m === 'full') {
    activeChecks = CHECKS.map(c => c.id);
  } else {
    activeChecks = [checkId];
  }

  // Init results
  results = {};
  activeChecks.forEach(id => {
    results[id] = { status: 'checking', value: '...' };
  });

  menuScreen.classList.remove('active');
  cameraScreen.classList.add('active');
  renderStatus();
  startCamera();
}

function goBack() {
  stopCamera();
  mode = 'menu';
  activeChecks = [];
  cameraScreen.classList.remove('active');
  menuScreen.classList.add('active');
  btnCapture.disabled = true;
}

// ─── ANALYSIS LOOP ──────────────────────────────────────
function startAnalysisLoop() {
  function loop(timestamp) {
    animFrameId = requestAnimationFrame(loop);

    if (timestamp - lastAnalysisTime < ANALYSIS_INTERVAL) return;
    lastAnalysisTime = timestamp;

    if (!video.videoWidth) return;

    // Resize overlay to match video if needed
    if (overlayCanvas.width !== video.videoWidth) resizeOverlay();

    // Draw downsampled frame for analysis
    analysisCtx.drawImage(video, 0, 0, ANALYSIS_W, ANALYSIS_H);
    const imageData = analysisCtx.getImageData(0, 0, ANALYSIS_W, ANALYSIS_H);
    const gray = toGrayscale(imageData);

    // Run active checks
    activeChecks.forEach(id => {
      results[id] = runCheck(id, imageData, gray);
    });

    // Update capture button (shot tracker warn doesn't block capture)
    const allPass = activeChecks.every(id => {
      const s = results[id].status;
      return s === 'pass' || (id === 21 && s === 'warn');
    });
    btnCapture.disabled = !allPass;

    // Draw overlays
    drawOverlays();
    renderStatus();

    // Store frame for motion blur
    prevGrayFrame = gray;
  }
  animFrameId = requestAnimationFrame(loop);
}

// ─── CHECK DISPATCHER ───────────────────────────────────
function runCheck(id, imageData, gray) {
  switch (id) {
    case 1:  return checkLevel();
    case 2:  return checkSteady();
    case 3:  return checkUpright();
    case 4:  return checkBrightness(imageData);
    case 5:  return checkOverexposure(imageData);
    case 6:  return checkEvenLighting(imageData);
    case 7:  return checkFocus(gray);
    case 8:  return checkMotionBlur(gray);
    case 9:  return checkEdgeRegion(gray, 'top');
    case 10: return checkEdgeRegion(gray, 'bottom');
    case 11: return checkEdgeRegion(gray, 'left');
    case 12: return checkEdgeRegion(gray, 'right');
    case 13: return checkCornerCount();
    case 14: return { status: 'pass', value: 'ON' };  // grid always drawn
    case 15: return checkCoverage(gray);
    case 16: return checkLandscape();
    case 17: return checkColorBalance(imageData);
    case 18: return checkBacklight(imageData);
    case 19: return checkObstruction(gray);
    case 20: return checkLinesStraight();
    case 21: return checkShotTracker();
    default: return { status: 'checking', value: '?' };
  }
}

// ─── UTILITY ────────────────────────────────────────────
function toGrayscale(imageData) {
  const { data, width, height } = imageData;
  const gray = new Float32Array(width * height);
  for (let i = 0; i < gray.length; i++) {
    const j = i * 4;
    gray[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
  }
  return gray;
}

function luminanceAt(data, i) {
  const j = i * 4;
  return 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
}

// ─── CHECK 1: PHONE LEVEL ──────────────────────────────
function checkLevel() {
  const tilt = Math.abs(orientation.gamma);
  const pass = tilt < 5;
  return {
    status: pass ? 'pass' : tilt < 10 ? 'warn' : 'fail',
    value: tilt.toFixed(1) + '\u00B0'
  };
}

// ─── CHECK 2: HOLD STEADY ──────────────────────────────
function checkSteady() {
  return {
    status: isSteady ? 'pass' : 'fail',
    value: isSteady ? 'Stable' : 'Moving'
  };
}

// ─── CHECK 3: PHONE UPRIGHT ────────────────────────────
function checkUpright() {
  const beta = orientation.beta;
  const pass = beta >= 80 && beta <= 100;
  const warn = beta >= 70 && beta <= 110;
  return {
    status: pass ? 'pass' : warn ? 'warn' : 'fail',
    value: beta.toFixed(0) + '\u00B0'
  };
}

// ─── CHECK 4: BRIGHTNESS ───────────────────────────────
function checkBrightness(imageData) {
  const { data } = imageData;
  const pixels = data.length / 4;
  let sum = 0;
  // sample every 4th pixel for speed
  let sampled = 0;
  for (let i = 0; i < pixels; i += 4) {
    sum += luminanceAt(data, i);
    sampled++;
  }
  const avg = sum / sampled;
  const pass = avg >= 60 && avg <= 220;
  const warn = avg >= 40 && avg <= 240;
  return {
    status: pass ? 'pass' : warn ? 'warn' : 'fail',
    value: avg.toFixed(0)
  };
}

// ─── CHECK 5: NOT OVEREXPOSED ──────────────────────────
function checkOverexposure(imageData) {
  const { data } = imageData;
  const pixels = data.length / 4;
  let bright = 0;
  let sampled = 0;
  for (let i = 0; i < pixels; i += 4) {
    if (luminanceAt(data, i) > 250) bright++;
    sampled++;
  }
  const pct = (bright / sampled) * 100;
  const pass = pct < 10;
  return {
    status: pass ? 'pass' : pct < 20 ? 'warn' : 'fail',
    value: pct.toFixed(1) + '%'
  };
}

// ─── CHECK 6: EVEN LIGHTING ────────────────────────────
function checkEvenLighting(imageData) {
  const { data } = imageData;
  const cols = 4, rows = 4;
  const cellW = Math.floor(ANALYSIS_W / cols);
  const cellH = Math.floor(ANALYSIS_H / rows);
  const means = [];

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let sum = 0, count = 0;
      for (let y = r * cellH; y < (r + 1) * cellH; y += 2) {
        for (let x = c * cellW; x < (c + 1) * cellW; x += 2) {
          sum += luminanceAt(data, y * ANALYSIS_W + x);
          count++;
        }
      }
      means.push(sum / count);
    }
  }

  const avg = means.reduce((a, b) => a + b, 0) / means.length;
  const variance = means.reduce((s, v) => s + (v - avg) ** 2, 0) / means.length;
  const stdDev = Math.sqrt(variance);
  const pass = stdDev < 30;
  return {
    status: pass ? 'pass' : stdDev < 50 ? 'warn' : 'fail',
    value: 'SD ' + stdDev.toFixed(0)
  };
}

// ─── CHECK 7: IN FOCUS (LAPLACIAN VARIANCE) ────────────
function checkFocus(gray) {
  const w = ANALYSIS_W, h = ANALYSIS_H;
  let sum = 0, sum2 = 0, count = 0;

  // Laplacian kernel: 0 -1 0 / -1 4 -1 / 0 -1 0
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const lap = 4 * gray[y * w + x]
        - gray[(y - 1) * w + x]
        - gray[(y + 1) * w + x]
        - gray[y * w + (x - 1)]
        - gray[y * w + (x + 1)];
      sum += lap;
      sum2 += lap * lap;
      count++;
    }
  }

  const mean = sum / count;
  const variance = (sum2 / count) - (mean * mean);
  const score = Math.min(variance / 100, 999); // normalize
  const pass = score > 80;
  return {
    status: pass ? 'pass' : score > 40 ? 'warn' : 'fail',
    value: score.toFixed(0)
  };
}

// ─── CHECK 8: NO MOTION BLUR ───────────────────────────
function checkMotionBlur(gray) {
  if (!prevGrayFrame) return { status: 'checking', value: '...' };

  let diff = 0;
  const len = gray.length;
  // sample every 8th pixel
  let sampled = 0;
  for (let i = 0; i < len; i += 8) {
    diff += Math.abs(gray[i] - prevGrayFrame[i]);
    sampled++;
  }
  const avgDiff = diff / sampled;
  const pass = avgDiff < 5;
  return {
    status: pass ? 'pass' : avgDiff < 12 ? 'warn' : 'fail',
    value: avgDiff.toFixed(1)
  };
}

// ─── CHECKS 9-12: EDGE DETECTION IN REGIONS ────────────
function checkEdgeRegion(gray, region) {
  const w = ANALYSIS_W, h = ANALYSIS_H;
  let x0, y0, x1, y1;
  let detectHorizontal;

  switch (region) {
    case 'top':
      x0 = 0; y0 = 0; x1 = w; y1 = Math.floor(h * 0.2);
      detectHorizontal = true;
      break;
    case 'bottom':
      x0 = 0; y0 = Math.floor(h * 0.8); x1 = w; y1 = h;
      detectHorizontal = true;
      break;
    case 'left':
      x0 = 0; y0 = 0; x1 = Math.floor(w * 0.2); y1 = h;
      detectHorizontal = false;
      break;
    case 'right':
      x0 = Math.floor(w * 0.8); y0 = 0; x1 = w; y1 = h;
      detectHorizontal = false;
      break;
  }

  let edgeSum = 0;
  let count = 0;

  for (let y = Math.max(y0, 1); y < Math.min(y1, h - 1); y += 2) {
    for (let x = Math.max(x0, 1); x < Math.min(x1, w - 1); x += 2) {
      let gradient;
      if (detectHorizontal) {
        // Vertical Sobel (detects horizontal edges)
        gradient = Math.abs(
          -gray[(y - 1) * w + (x - 1)] - 2 * gray[(y - 1) * w + x] - gray[(y - 1) * w + (x + 1)]
          + gray[(y + 1) * w + (x - 1)] + 2 * gray[(y + 1) * w + x] + gray[(y + 1) * w + (x + 1)]
        );
      } else {
        // Horizontal Sobel (detects vertical edges)
        gradient = Math.abs(
          -gray[(y - 1) * w + (x - 1)] + gray[(y - 1) * w + (x + 1)]
          - 2 * gray[y * w + (x - 1)] + 2 * gray[y * w + (x + 1)]
          - gray[(y + 1) * w + (x - 1)] + gray[(y + 1) * w + (x + 1)]
        );
      }
      edgeSum += gradient;
      count++;
    }
  }

  const avgEdge = edgeSum / count;
  const pass = avgEdge > 15;
  const label = region === 'top' ? 'Ceiling' : region === 'bottom' ? 'Floor' : region === 'left' ? 'L Wall' : 'R Wall';

  // Store edge result for corner count check
  results['_edge_' + region] = pass;

  return {
    status: pass ? 'pass' : avgEdge > 8 ? 'warn' : 'fail',
    value: label + ' ' + avgEdge.toFixed(0)
  };
}

// ─── CHECK 13: CORNER COUNT ────────────────────────────
function checkCornerCount() {
  const edges = ['top', 'bottom', 'left', 'right'];
  const found = edges.filter(e => results['_edge_' + e] === true).length;
  return {
    status: found >= 3 ? 'pass' : found >= 2 ? 'warn' : 'fail',
    value: found + '/4 walls'
  };
}

// ─── CHECK 15: ROOM COVERAGE ───────────────────────────
function checkCoverage(gray) {
  // Measure how much of the frame has texture (not blank)
  const w = ANALYSIS_W, h = ANALYSIS_H;
  let textured = 0;
  let total = 0;

  for (let y = 2; y < h - 2; y += 3) {
    for (let x = 2; x < w - 2; x += 3) {
      const center = gray[y * w + x];
      const right = gray[y * w + (x + 1)];
      const below = gray[(y + 1) * w + x];
      const localVar = Math.abs(center - right) + Math.abs(center - below);
      if (localVar > 8) textured++;
      total++;
    }
  }

  const pct = (textured / total) * 100;
  return {
    status: pct > 60 ? 'pass' : pct > 40 ? 'warn' : 'fail',
    value: pct.toFixed(0) + '%'
  };
}

// ─── CHECK 16: LANDSCAPE MODE ───────────────────────────
function checkLandscape() {
  const isLandscape = window.innerWidth > window.innerHeight;
  return {
    status: isLandscape ? 'pass' : 'fail',
    value: isLandscape ? 'Landscape' : 'Portrait'
  };
}

// ─── CHECK 17: COLOR BALANCE ────────────────────────────
function checkColorBalance(imageData) {
  const { data } = imageData;
  const pixels = data.length / 4;
  let rSum = 0, gSum = 0, bSum = 0;
  let sampled = 0;
  for (let i = 0; i < pixels; i += 4) {
    const j = i * 4;
    rSum += data[j];
    gSum += data[j + 1];
    bSum += data[j + 2];
    sampled++;
  }
  const rAvg = rSum / sampled;
  const gAvg = gSum / sampled;
  const bAvg = bSum / sampled;
  const lum = (rAvg + gAvg + bAvg) / 3;

  const rDev = Math.abs(rAvg - lum);
  const gDev = Math.abs(gAvg - lum);
  const bDev = Math.abs(bAvg - lum);
  const maxDev = Math.max(rDev, gDev, bDev);

  let cast = 'Neutral';
  if (maxDev > 15) {
    if (rDev === maxDev) cast = rAvg > lum ? 'Warm' : 'Cool';
    else if (bDev === maxDev) cast = bAvg > lum ? 'Cool' : 'Warm';
    else cast = gAvg > lum ? 'Green' : 'Magenta';
  }

  return {
    status: maxDev < 20 ? 'pass' : maxDev < 35 ? 'warn' : 'fail',
    value: cast + ' (' + maxDev.toFixed(0) + ')'
  };
}

// ─── CHECK 18: NO BACKLIGHT ────────────────────────────
function checkBacklight(imageData) {
  const { data } = imageData;
  const topRows = Math.floor(ANALYSIS_H * 0.25);
  let topSum = 0, topCount = 0;
  let botSum = 0, botCount = 0;

  for (let y = 0; y < ANALYSIS_H; y += 2) {
    for (let x = 0; x < ANALYSIS_W; x += 2) {
      const lum = luminanceAt(data, y * ANALYSIS_W + x);
      if (y < topRows) { topSum += lum; topCount++; }
      else { botSum += lum; botCount++; }
    }
  }

  const topAvg = topSum / topCount;
  const botAvg = botSum / botCount;
  const ratio = topAvg / Math.max(botAvg, 1);

  return {
    status: ratio < 1.8 ? 'pass' : ratio < 2.5 ? 'warn' : 'fail',
    value: 'Ratio ' + ratio.toFixed(1)
  };
}

// ─── CHECK 19: NO OBSTRUCTION ──────────────────────────
function checkObstruction(gray) {
  const w = ANALYSIS_W, h = ANALYSIS_H;
  const cs = Math.floor(Math.min(w, h) * 0.12);

  const corners = [
    { x0: 0, y0: 0 },
    { x0: w - cs, y0: 0 },
    { x0: 0, y0: h - cs },
    { x0: w - cs, y0: h - cs },
  ];

  let obstructed = 0;
  corners.forEach(({ x0, y0 }) => {
    let sum = 0, sum2 = 0, count = 0;
    for (let y = y0; y < y0 + cs; y += 2) {
      for (let x = x0; x < x0 + cs; x += 2) {
        const v = gray[y * w + x];
        sum += v;
        sum2 += v * v;
        count++;
      }
    }
    const mean = sum / count;
    const variance = (sum2 / count) - (mean * mean);
    if (mean < 40 && variance < 200) obstructed++;
  });

  return {
    status: obstructed === 0 ? 'pass' : obstructed === 1 ? 'warn' : 'fail',
    value: obstructed === 0 ? 'Clear' : obstructed + ' corner(s)'
  };
}

// ─── CHECK 20: LINES STRAIGHT ──────────────────────────
function checkLinesStraight() {
  const tilt = Math.abs(orientation.gamma);
  return {
    status: tilt < 3 ? 'pass' : tilt < 7 ? 'warn' : 'fail',
    value: tilt < 3 ? 'Straight' : tilt.toFixed(1) + '\u00B0 tilt'
  };
}

// ─── CHECK 21: SHOT TRACKER ────────────────────────────
function checkShotTracker() {
  const heading = orientation.alpha;
  const count = capturedAngles.length;

  let tooClose = false;
  for (const prev of capturedAngles) {
    let diff = Math.abs(heading - prev);
    if (diff > 180) diff = 360 - diff;
    if (diff < 30) { tooClose = true; break; }
  }

  let value = heading.toFixed(0) + '\u00B0 \u00B7 ' + count + ' shot' + (count !== 1 ? 's' : '');
  if (tooClose) value += ' \u00B7 Similar!';

  return {
    status: tooClose ? 'warn' : 'pass',
    value: value
  };
}

// ─── DRAW OVERLAYS ──────────────────────────────────────
function drawOverlays() {
  const w = overlayCanvas.width;
  const h = overlayCanvas.height;
  overlayCtx.clearRect(0, 0, w, h);

  // Grid overlay (check 14, always drawn in camera mode)
  if (activeChecks.includes(14) || mode === 'full') {
    drawGrid(w, h);
  }

  // Bubble level indicator (check 1)
  if (activeChecks.includes(1)) {
    drawBubbleLevel(w, h);
  }

  // Angle indicator (check 3)
  if (activeChecks.includes(3)) {
    drawAngleIndicator(w, h);
  }

  // Edge region labels (checks 9-12)
  if (activeChecks.some(id => id >= 9 && id <= 12)) {
    drawEdgeLabels(w, h);
  }
}

function drawGrid(w, h) {
  overlayCtx.strokeStyle = 'rgba(255,255,255,0.3)';
  overlayCtx.lineWidth = 1;

  // Vertical thirds
  overlayCtx.beginPath();
  overlayCtx.moveTo(w / 3, 0);
  overlayCtx.lineTo(w / 3, h);
  overlayCtx.moveTo((2 * w) / 3, 0);
  overlayCtx.lineTo((2 * w) / 3, h);
  // Horizontal thirds
  overlayCtx.moveTo(0, h / 3);
  overlayCtx.lineTo(w, h / 3);
  overlayCtx.moveTo(0, (2 * h) / 3);
  overlayCtx.lineTo(w, (2 * h) / 3);
  overlayCtx.stroke();
}

function drawBubbleLevel(w, h) {
  const cx = w / 2;
  const cy = h - 100;
  const r = 40;

  // Outer circle
  overlayCtx.beginPath();
  overlayCtx.arc(cx, cy, r, 0, Math.PI * 2);
  overlayCtx.strokeStyle = 'rgba(255,255,255,0.5)';
  overlayCtx.lineWidth = 2;
  overlayCtx.stroke();

  // Center target
  overlayCtx.beginPath();
  overlayCtx.arc(cx, cy, 4, 0, Math.PI * 2);
  overlayCtx.fillStyle = 'rgba(255,255,255,0.5)';
  overlayCtx.fill();

  // Bubble position based on gamma/beta offset
  const bx = cx + (orientation.gamma / 45) * r;
  const by = cy + ((orientation.beta - 90) / 45) * r;
  const tilt = Math.sqrt(orientation.gamma ** 2 + (orientation.beta - 90) ** 2);
  const color = tilt < 5 ? 'rgba(34,197,94,0.9)' : tilt < 10 ? 'rgba(234,179,8,0.9)' : 'rgba(239,68,68,0.9)';

  overlayCtx.beginPath();
  overlayCtx.arc(bx, by, 8, 0, Math.PI * 2);
  overlayCtx.fillStyle = color;
  overlayCtx.fill();
}

function drawAngleIndicator(w, h) {
  const cx = w - 50;
  const cy = h / 2;
  const len = 60;
  const beta = orientation.beta;
  const angleRad = ((beta - 90) * Math.PI) / 180;

  overlayCtx.save();
  overlayCtx.translate(cx, cy);
  overlayCtx.rotate(angleRad);

  // Phone outline
  overlayCtx.strokeStyle = beta >= 80 && beta <= 100 ? 'rgba(34,197,94,0.8)' : 'rgba(239,68,68,0.8)';
  overlayCtx.lineWidth = 3;
  overlayCtx.strokeRect(-10, -len / 2, 20, len);

  overlayCtx.restore();

  // Angle text
  overlayCtx.fillStyle = '#fff';
  overlayCtx.font = '12px sans-serif';
  overlayCtx.textAlign = 'center';
  overlayCtx.fillText(beta.toFixed(0) + '\u00B0', cx, cy + len / 2 + 20);
}

function drawEdgeLabels(w, h) {
  overlayCtx.font = 'bold 14px sans-serif';
  overlayCtx.textAlign = 'center';

  const labels = [
    { id: 9,  text: 'CEILING', x: w / 2, y: 24 },
    { id: 10, text: 'FLOOR',   x: w / 2, y: h - 12 },
    { id: 11, text: 'L WALL',  x: 40,    y: h / 2 },
    { id: 12, text: 'R WALL',  x: w - 40, y: h / 2 },
  ];

  labels.forEach(l => {
    if (!activeChecks.includes(l.id)) return;
    const r = results[l.id];
    if (!r) return;
    const color = r.status === 'pass' ? '#22c55e' : r.status === 'warn' ? '#eab308' : '#ef4444';
    const icon = r.status === 'pass' ? ' OK' : ' ?';

    overlayCtx.fillStyle = 'rgba(0,0,0,0.5)';
    const metrics = overlayCtx.measureText(l.text + icon);
    overlayCtx.fillRect(l.x - metrics.width / 2 - 4, l.y - 12, metrics.width + 8, 18);

    overlayCtx.fillStyle = color;
    overlayCtx.fillText(l.text + icon, l.x, l.y);
  });
}

// ─── STATUS PANEL ───────────────────────────────────────
function renderStatus() {
  statusList.innerHTML = '';
  activeChecks.forEach(id => {
    const check = CHECKS.find(c => c.id === id);
    const r = results[id] || { status: 'checking', value: '...' };
    const chip = document.createElement('span');
    chip.className = 'status-chip ' + r.status;
    chip.innerHTML = '<span class="status-name">' + check.name + '</span> <span class="status-value">' + r.value + '</span>';
    statusList.appendChild(chip);
  });
}

// ─── CAPTURE ────────────────────────────────────────────
function capturePhoto() {
  // Record compass heading for shot tracker
  capturedAngles.push(orientation.alpha);

  // Draw full-res frame to a temp canvas and download
  const tempCanvas = document.createElement('canvas');
  tempCanvas.width = video.videoWidth;
  tempCanvas.height = video.videoHeight;
  const ctx = tempCanvas.getContext('2d');
  ctx.drawImage(video, 0, 0);

  const link = document.createElement('a');
  link.download = 'room-photo-' + Date.now() + '.jpg';
  link.href = tempCanvas.toDataURL('image/jpeg', 0.92);
  link.click();
}
