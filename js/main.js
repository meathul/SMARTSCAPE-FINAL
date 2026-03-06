function showPage(pageId) {
  document.querySelectorAll('.page').forEach(page => {
    page.classList.remove('active');
  });
  document.getElementById(pageId).classList.add('active');
}

// ---- Small utilities (used across dashboard + export) ----
function safeJsonParse(text) {
  try {
    if (text === null || text === undefined) return null;
    if (typeof text !== 'string') return text; // already an object?
    const t = text.trim();
    if (!t) return null;
    return JSON.parse(t);
  } catch {
    return null;
  }
}

function loadFromStorage(key) {
  try {
    const v = sessionStorage.getItem(key);
    if (v !== null && v !== undefined) return v;
  } catch {}
  try {
    const v = localStorage.getItem(key);
    if (v !== null && v !== undefined) return v;
  } catch {}
  return null;
}

function escapeHtml(s) {
  const str = String(s ?? '');
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

// Always log once so we know this JS file is loaded
console.log('[smartscape] main.js loaded');

// ---- Dashboard helpers (self-contained so dashboard doesn't fail if other scripts are missing) ----
function clamp01(x) {
  const n = Number(x);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function normalizeRiskFromModelOutput(rawScore) {
  // Map model output band (~0.5..0.6) into a 0..1 risk score.
  // 0.5 -> 0 (lower risk), 0.6 -> 1 (higher risk)
  const lo = Number(localStorage.getItem('smartscape_risk_lo') ?? '0.5');
  const hi = Number(localStorage.getItem('smartscape_risk_hi') ?? '0.6');
  const x = Number(rawScore);
  if (!Number.isFinite(x)) return 0;
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) return clamp01(x);
  return clamp01((x - lo) / (hi - lo));
}

function formatWeatherCode(code) {
  // Open-Meteo weather_code table (compact mapping)
  const c = Number(code);
  if (!Number.isFinite(c)) return '--';
  const map = new Map([
    [0, 'Clear sky'],
    [1, 'Mainly clear'],
    [2, 'Partly cloudy'],
    [3, 'Overcast'],
    [45, 'Fog'],
    [48, 'Depositing rime fog'],
    [51, 'Light drizzle'],
    [53, 'Moderate drizzle'],
    [55, 'Dense drizzle'],
    [61, 'Slight rain'],
    [63, 'Moderate rain'],
    [65, 'Heavy rain'],
    [71, 'Slight snow'],
    [73, 'Moderate snow'],
    [75, 'Heavy snow'],
    [80, 'Rain showers'],
    [81, 'Rain showers'],
    [82, 'Violent showers'],
    [95, 'Thunderstorm'],
    [96, 'Thunderstorm + hail'],
    [99, 'Thunderstorm + hail'],
  ]);
  return map.get(c) ?? `Code ${c}`;
}

async function loadWeatherForCentroid(centroid) {
  const tempEl = document.getElementById('weather-temp');
  const windEl = document.getElementById('weather-wind');
  const condEl = document.getElementById('weather-condition');
  const timeEl = document.getElementById('weather-time');

  // If card isn't present, skip
  if (!tempEl && !windEl && !condEl && !timeEl) return;

  // No centroid yet
  if (!centroid || !Number.isFinite(centroid.lat) || !Number.isFinite(centroid.lon)) {
    if (tempEl) tempEl.textContent = '--';
    if (windEl) windEl.textContent = '--';
    if (condEl) condEl.textContent = 'Draw a polygon to fetch weather';
    if (timeEl) timeEl.textContent = '--';
    return;
  }

  if (tempEl) tempEl.textContent = 'Loading…';
  if (windEl) windEl.textContent = 'Loading…';
  if (condEl) condEl.textContent = 'Loading…';
  if (timeEl) timeEl.textContent = 'Loading…';

  try {
    const url = `/api/weather?lat=${encodeURIComponent(centroid.lat)}&lon=${encodeURIComponent(centroid.lon)}`;
    const res = await fetch(url);
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`weather ${res.status}: ${txt}`);
    }
    const data = await res.json();
    const cur = data?.current;

    const t = Number(cur?.temperature_c);
    const ws = Number(cur?.wind_speed_kmh);
    const wd = Number(cur?.wind_direction_deg);
    const wc = cur?.weather_code;
    const tm = String(cur?.time ?? '');

    if (tempEl) tempEl.textContent = Number.isFinite(t) ? `${t.toFixed(1)} °C` : '--';
    if (windEl) {
      const wtxt = Number.isFinite(ws) ? `${ws.toFixed(1)} km/h` : '--';
      const dTxt = Number.isFinite(wd) ? ` @ ${Math.round(wd)}°` : '';
      windEl.textContent = `${wtxt}${dTxt}`;
    }
    if (condEl) condEl.textContent = formatWeatherCode(wc);
    if (timeEl) timeEl.textContent = tm || '--';

  } catch (e) {
    console.error('Failed to load weather', e);
    if (tempEl) tempEl.textContent = '--';
    if (windEl) windEl.textContent = '--';
    if (condEl) condEl.textContent = 'Weather unavailable';
    if (timeEl) timeEl.textContent = '--';
  }
}

function scoreToClimateScore(score01) {
  // 0..1 danger -> 0..100 resilience (higher is better)
  const s = clamp01(score01);
  return Math.round((1 - s) * 100);
}

function riskFromScore01(score01) {
  const s = clamp01(score01);
  if (s >= 0.85) return { label: 'VERY HIGH', cls: 'risk-very-high' };
  if (s >= 0.65) return { label: 'HIGH', cls: 'risk-high' };
  if (s >= 0.40) return { label: 'MEDIUM', cls: 'risk-medium' };
  return { label: 'LOW', cls: 'risk-low' };
}

function setBadge(el, risk) {
  if (!el || !risk) return;
  el.textContent = risk.label ?? '--';

  // remove any previous risk-* class
  const rm = [];
  el.classList.forEach(c => { if (c.startsWith('risk-')) rm.push(c); });
  rm.forEach(c => el.classList.remove(c));

  if (risk.cls) el.classList.add(risk.cls);
}

// Dashboard: populate from stored result
(function hydrateDashboard() {
  const run = () => {
    const regionTitle = document.getElementById('region-title');
    const regionSubtitle = document.getElementById('region-subtitle');
    const climateScoreEl = document.getElementById('climate-score');
    const uhiEl = document.getElementById('uhi-risk');
    const floodEl = document.getElementById('flood-risk');
    const modelOutEl = document.getElementById('model-output');
    const centroidEl = document.getElementById('centroid');
    const usedRowEl = document.getElementById('used-row');
    const foliumFrame = document.getElementById('folium-map');

    // If this isn't the dashboard page, skip
    if (!climateScoreEl && !modelOutEl && !foliumFrame) return;

    // Visible debug banner on dashboard (remove later)
    try {
      const bannerId = 'smartscape-debug-banner';
      let banner = document.getElementById(bannerId);
      if (!banner) {
        banner = document.createElement('div');
        banner.id = bannerId;
        banner.style.position = 'fixed';
        banner.style.left = '12px';
        banner.style.bottom = '12px';
        banner.style.zIndex = '9999';
        banner.style.background = 'rgba(17,24,39,0.92)';
        banner.style.color = '#fff';
        banner.style.padding = '8px 10px';
        banner.style.borderRadius = '10px';
        banner.style.fontSize = '12px';
        banner.style.fontFamily = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';
        banner.style.maxWidth = '60vw';
        banner.style.whiteSpace = 'pre-wrap';
        banner.textContent = 'dashboard script: running…\n';
        document.body.appendChild(banner);
      }

      const addLine = (s) => {
        banner.textContent += `${s}\n`;
      };

      addLine('main.js loaded ✅');

      // Read stored analysis result (set by selector.html)
      const get = (k) => sessionStorage.getItem(k) ?? localStorage.getItem(k);
      const resultRaw = get('smartscape_result');
      const polyRaw = get('smartscape_polygon_hazard');

      addLine(`smartscape_result present: ${!!resultRaw}`);
      addLine(`smartscape_polygon_hazard present: ${!!polyRaw}`);

      const result = resultRaw ? (() => { try { return JSON.parse(resultRaw); } catch { return null; } })() : null;
      const poly = polyRaw ? (() => { try { return JSON.parse(polyRaw); } catch { return null; } })() : null;

      const hasPoly = !!(poly && poly.status === 'ok' && (Number.isFinite(Number(poly.score_mean)) || Array.isArray(poly.points)));

      // Render Folium heatmap into iframe if polygon exists
      async function renderFolium() {
        if (!foliumFrame) return;

        // Show immediate loading state
        foliumFrame.srcdoc = '<!doctype html><html><body style="font-family:system-ui; padding:12px; color:#111;">Loading map…</body></html>';

        const regionForMap = result?.region;
        if (!regionForMap || String(regionForMap.type) !== 'Polygon') {
          foliumFrame.srcdoc = '<!doctype html><html><body style="font-family:system-ui; padding:12px; color:#111;">Draw a polygon in Analyze to see the heatmap here.</body></html>';
          return;
        }

        // Load via iframe src to ensure Leaflet JS/CSS in Folium HTML executes reliably
        try {
          const regionParam = encodeURIComponent(JSON.stringify(regionForMap));
          foliumFrame.removeAttribute('srcdoc');
          foliumFrame.src = `/api/polygon-hazard-folium?region=${regionParam}`;
        } catch (e) {
          console.error('Failed to set iframe src', e);
          foliumFrame.srcdoc = '<!doctype html><html><body style="font-family:system-ui; padding:12px; color:#111;">Failed to render map.</body></html>';
        }
      }

      // kick map rendering now that `result` exists in scope
      renderFolium();

      if (!result && !hasPoly) {
        if (regionTitle) regionTitle.textContent = 'Region Analysis';
        if (regionSubtitle) regionSubtitle.textContent = 'No analysis result yet. Go to Analyze.';
        if (climateScoreEl) climateScoreEl.textContent = '--';
        if (modelOutEl) modelOutEl.textContent = '--';
        return;
      }

      // Prefer polygon mean score if available (this comes from synthetic dataset + booster)
      const polyMean = hasPoly ? Number(poly.score_mean) : NaN;
      const polyP90 = hasPoly ? Number(poly.score_p90) : NaN;
      const polyN = hasPoly ? (poly.n_points ?? (Array.isArray(poly.points) ? poly.points.length : null)) : null;

      // IMPORTANT: model outputs are in ~[0.5,0.6]. Normalize into a 0..1 risk score for UI.
      const rawScore = Number.isFinite(polyMean) ? polyMean : Number(result?.prediction);
      const pred01 = normalizeRiskFromModelOutput(rawScore);
      const climateScore = scoreToClimateScore(pred01);

      // For polygon analysis, prefer polygon centroid (if present), else use analyze-region centroid
      const centroidArr = (hasPoly && Array.isArray(poly.centroid) && poly.centroid.length === 2)
        ? poly.centroid
        : (Array.isArray(result?.centroid) && result.centroid.length === 2 ? result.centroid : null);

      const centroid = Array.isArray(centroidArr) && centroidArr.length === 2
        ? { lat: Number(centroidArr[0]), lon: Number(centroidArr[1]) }
        : null;

      // Fetch current weather for centroid
      loadWeatherForCentroid(centroid);

      if (regionTitle) regionTitle.textContent = 'Region Analysis';
      if (regionSubtitle) {
        if (centroid && Number.isFinite(centroid.lat) && Number.isFinite(centroid.lon)) {
          regionSubtitle.textContent = `Centroid: ${centroid.lat.toFixed(5)}, ${centroid.lon.toFixed(5)}`;
        } else {
          regionSubtitle.textContent = 'Centroid: (not available)';
        }
      }

      if (climateScoreEl) climateScoreEl.textContent = String(climateScore);

      if (modelOutEl) {
        if (hasPoly && Number.isFinite(polyMean)) {
          const p90Txt = Number.isFinite(polyP90) ? ` (p90 ${normalizeRiskFromModelOutput(polyP90).toFixed(4)})` : '';
          const nTxt = (polyN !== null && polyN !== undefined) ? `, n=${polyN}` : '';
          modelOutEl.textContent = `${pred01.toFixed(4)}${p90Txt}${nTxt}`;
        } else {
          modelOutEl.textContent = Number.isFinite(pred01) ? pred01.toFixed(4) : '--';
        }
      }

      if (centroidEl) {
        centroidEl.textContent = centroid && Number.isFinite(centroid.lat) && Number.isFinite(centroid.lon)
          ? `${centroid.lat.toFixed(5)}, ${centroid.lon.toFixed(5)}`
          : '--';
      }

      // Hide "Data Row Used" for polygon mode (random-row is not meaningful there)
      if (usedRowEl) {
        const row = usedRowEl.closest('.metric-row');
        if (hasPoly && row) {
          row.style.display = 'none';
        } else {
          row.style.display = '';
          usedRowEl.textContent = (result?.used_row_index ?? '--').toString();
        }
      }

      // Derive risk buckets from the chosen score
      const uhiRisk = riskFromScore01(pred01);
      const floodRisk = riskFromScore01(Math.min(1, pred01 * 0.9 + 0.05));
      setBadge(uhiEl, uhiRisk);
      setBadge(floodEl, floodRisk);

      // Recommendations driven by hazard
      const rec1 = document.getElementById('rec-1');
      const rec2 = document.getElementById('rec-2');
      const rec3 = document.getElementById('rec-3');

      const setRec = (el, title, body) => {
        if (!el) return;
        const strong = el.querySelector('strong');
        const p = el.querySelector('p');
        if (strong) strong.textContent = title;
        if (p) p.textContent = body;
      };

      async function loadAISuggestions() {
        // Always avoid empty section: show loading immediately
        setRec(rec1, 'Loading…', 'Generating recommendations for your selected area.');
        setRec(rec2, 'Loading…', 'Generating recommendations for your selected area.');
        setRec(rec3, 'Loading…', 'Generating recommendations for your selected area.');

        const regionForAi = result?.region;
        if (!regionForAi || String(regionForAi.type) !== 'Polygon') {
          setRec(rec1, 'Draw a polygon', 'Go to Analyze and draw a polygon to get tailored recommendations.');
          setRec(rec2, 'Tip', 'Prefer smaller polygons for more localized insights.');
          setRec(rec3, 'Tip', 'Use the hazard heatmap to identify hotspots inside the polygon.');
          return;
        }

        // Debug: show the exact payload size (do NOT log full coordinates)
        const coordCount = Array.isArray(regionForAi.coordinates) ? regionForAi.coordinates.length : 0;
        console.debug('[dashboard] sending ai-suggestions polygon vertices:', coordCount);

        try {
          const payload = {
            region: regionForAi,
            // send normalized risk scores to the AI layer so it matches dashboard/heatmap
            score_mean: hasPoly ? normalizeRiskFromModelOutput(polyMean) : pred01,
            score_p90: hasPoly && Number.isFinite(polyP90) ? normalizeRiskFromModelOutput(polyP90) : null
          };

          const res = await fetch('/api/ai-suggestions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          });

          if (!res.ok) {
            const txt = await res.text();
            throw new Error(`ai-suggestions ${res.status}: ${txt}`);
          }
          const data = await res.json();
          console.debug('[dashboard] ai-suggestions response source:', data?.source);

          // Store for PDF export / later use
          try {
            sessionStorage.setItem('smartscape_ai_suggestions', JSON.stringify(data));
          } catch (e) {
            // ignore quota/private mode
          }

          // If LLM returned key metrics, use them for dashboard badges
          const km = data?.key_metrics;
          if (km && typeof km === 'object') {
            const uhi = String(km.uhi_risk ?? '').trim().toUpperCase();
            const flood = String(km.flood_risk ?? '').trim().toUpperCase();

            const toRisk = (label) => {
              if (label === 'VERY HIGH') return { label: 'VERY HIGH', cls: 'risk-very-high' };
              if (label === 'HIGH') return { label: 'HIGH', cls: 'risk-high' };
              if (label === 'MEDIUM') return { label: 'MEDIUM', cls: 'risk-medium' };
              if (label === 'LOW') return { label: 'LOW', cls: 'risk-low' };
              return null;
            };

            const u = toRisk(uhi);
            const f = toRisk(flood);
            if (u) setBadge(uhiEl, u);
            if (f) setBadge(floodEl, f);
          }

          const list = Array.isArray(data?.suggestions) ? data.suggestions : [];

          if (list.length >= 1) setRec(rec1, list[0].title || 'Suggestion 1', list[0].detail || '');
          if (list.length >= 2) setRec(rec2, list[1].title || 'Suggestion 2', list[1].detail || '');
          if (list.length >= 3) setRec(rec3, list[2].title || 'Suggestion 3', list[2].detail || '');

          if (list.length === 0) {
            // backend should already fallback, but keep defensive UI
            setRec(rec1, 'Resilience planning', 'Improve drainage and increase green cover in vulnerable pockets.');
            setRec(rec2, 'Heat mitigation', 'Use shade trees and cool roofs/pavements to reduce heat stress.');
            setRec(rec3, 'Preparedness', 'Maintain drains and ensure safe egress routes during extreme rainfall.');
          }
        } catch (e) {
          console.error('Failed to load AI suggestions', e);
          setRec(rec1, 'AI suggestions failed', 'Check server logs and ensure OPENAI_API_KEY is set (.env loaded) and restart backend.');
          setRec(rec2, 'Fallback tips', 'Improve drainage and increase green cover in vulnerable pockets.');
          setRec(rec3, 'Fallback tips', 'Maintain drains and ensure safe egress routes during extreme rainfall.');
        }
      }

      // Load AI suggestions (uses server-side fallback if no LLM key configured)
      loadAISuggestions();

      // Keep deterministic recs as a backup if AI suggestions endpoint is disabled.
      if (pred01 >= 0.75) {
        setRec(rec1, 'Increase Green Cover', 'Prioritize tree planting and shaded corridors to reduce heat stress.');
        setRec(rec2, 'Improve Drainage', 'Audit stormwater drains and reduce surface runoff with permeable surfaces.');
        setRec(rec3, 'Cooling Interventions', 'Use cool roofs/pavements and add reflective surfaces in hotspots.');
      } else if (pred01 >= 0.4) {
        setRec(rec1, 'Targeted Greening', 'Add pocket parks and roadside greens in dense blocks.');
        setRec(rec2, 'Water Retention', 'Add rain gardens and small retention areas in low-lying plots.');
        setRec(rec3, 'Monitoring', 'Track temperature/flood markers to prioritize future upgrades.');
      } else {
        setRec(rec1, 'Maintain Green Assets', 'Protect existing trees and green infrastructure.');
        setRec(rec2, 'Preventive Maintenance', 'Keep drains clear; address minor flood points early.');
        setRec(rec3, 'Sustainable Growth', 'Follow climate-resilient zoning for new developments.');
      }
    } catch (e) {
      console.warn('[dashboard] debug banner failed', e);
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', run);
  } else {
    run();
  }
})();

// ---- PDF export (Dashboard) ----

function _setPdfBtnState(btn, state) {
  if (!btn) return;
  if (state === 'busy') {
    btn.disabled = true;
    btn.dataset.oldText = btn.textContent || 'Download PDF';
    btn.textContent = 'Preparing…';
  } else {
    btn.disabled = false;
    if (btn.dataset.oldText) btn.textContent = btn.dataset.oldText;
  }
}

async function ensureJsPDFLoaded() {
  // Prefer already-loaded global
  if (window.jspdf?.jsPDF) return;

  // Load LOCAL jsPDF first (works offline and avoids CDN + CSP surprises)
  // File exists in this repo: `assets/jspdf.umd.min.js`
  await new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-jspdf="1"]');
    if (existing) {
      // if it is already loaded we'll resolve immediately on next tick
      if (window.jspdf?.jsPDF) return resolve();
      existing.addEventListener('load', () => resolve());
      existing.addEventListener('error', () => reject(new Error('Failed to load local jsPDF')));
      return;
    }

    const s = document.createElement('script');
    s.dataset.jspdf = '1';
    // IMPORTANT: same-origin to avoid CSP issues
    s.src = '/ui/assets/jspdf.umd.min.js';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Failed to load local jsPDF (/ui/assets/jspdf.umd.min.js)'));
    document.head.appendChild(s);
  });

  if (!window.jspdf?.jsPDF) {
    throw new Error('jsPDF loaded but window.jspdf.jsPDF is missing');
  }
}

function getDashboardExportPayload() {
  const result = safeJsonParse(loadFromStorage('smartscape_result') || '');
  const polyHaz = safeJsonParse(loadFromStorage('smartscape_polygon_hazard') || '');
  const ai = safeJsonParse(loadFromStorage('smartscape_ai_suggestions') || '');

  const region = result?.region;
  const polygonCoords = (region && region.type === 'Polygon') ? region.coordinates : null;

  const keyMetrics = {
    climate_score: document.getElementById('climate-score')?.textContent ?? '--',
    uhi_risk: document.getElementById('uhi-risk')?.textContent ?? '--',
    flood_risk: document.getElementById('flood-risk')?.textContent ?? '--',
    model_output: document.getElementById('model-output')?.textContent ?? '--',
    centroid: document.getElementById('centroid')?.textContent ?? '--',
    score_mean: polyHaz?.score_mean ?? null,
    score_p90: polyHaz?.score_p90 ?? null,
    n_points: polyHaz?.n_points ?? null,
  };

  const suggestions = (ai && Array.isArray(ai.suggestions))
    ? ai.suggestions.slice(0, 3)
    : [
        {
          title: document.querySelector('#rec-1 strong')?.textContent ?? '',
          detail: document.querySelector('#rec-1 p')?.textContent ?? ''
        },
        {
          title: document.querySelector('#rec-2 strong')?.textContent ?? '',
          detail: document.querySelector('#rec-2 p')?.textContent ?? ''
        },
        {
          title: document.querySelector('#rec-3 strong')?.textContent ?? '',
          detail: document.querySelector('#rec-3 p')?.textContent ?? ''
        },
      ].filter(x => (x.title || x.detail));

  return {
    generated_at: new Date().toISOString(),
    polygon_coordinates: polygonCoords,
    key_metrics: keyMetrics,
    ai_suggestions: suggestions,
  };
}

function _downloadTextFile(filename, text, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function _openPrintDialogWithHtml(html, title = 'SmartScape Report') {
  const w = window.open('', '_blank', 'noopener,noreferrer');
  if (!w) throw new Error('Popup blocked (cannot open print view)');
  w.document.open();
  w.document.write(html);
  w.document.close();
  // Let layout settle then open print dialog
  setTimeout(() => {
    try { w.focus(); w.print(); } catch {}
  }, 250);
}

function _buildPrintableReportHtml(payload) {
  const km = payload?.key_metrics || {};
  const sugg = Array.isArray(payload?.ai_suggestions) ? payload.ai_suggestions : [];
  const coords = payload?.polygon_coordinates;

  // Keep it super simple, no inline JS, no external resources.
  return `<!doctype html>
<html><head>
<meta charset="utf-8" />
<title>${escapeHtml('SmartScape — Region Report')}</title>
<style>
  body{font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial; margin:24px; color:#111;}
  h1{margin:0 0 6px 0; font-size:20px;}
  .meta{color:#444; font-size:12px; margin-bottom:16px;}
  h2{margin-top:18px; font-size:14px;}
  ul{padding-left:18px;}
  .box{border:1px solid #e5e7eb; border-radius:10px; padding:12px; margin-top:10px;}
  pre{white-space:pre-wrap; word-break:break-word; font-size:11px;}
</style>
</head>
<body>
  <h1>SmartScape — Region Report</h1>
  <div class="meta">Generated at: ${escapeHtml(payload.generated_at || '')}</div>

  <h2>Key Metrics</h2>
  <div class="box">
    <div>Climate score: <strong>${escapeHtml(km.climate_score)}</strong></div>
    <div>UHI risk: <strong>${escapeHtml(km.uhi_risk)}</strong></div>
    <div>Flood risk: <strong>${escapeHtml(km.flood_risk)}</strong></div>
    <div>Model output: <strong>${escapeHtml(km.model_output)}</strong></div>
    <div>Centroid: <strong>${escapeHtml(km.centroid)}</strong></div>
  </div>

  <h2>AI Suggestions</h2>
  <div class="box">
    ${sugg.length ? '<ol>' + sugg.map(s => `<li><strong>${escapeHtml(s.title || '')}</strong><div>${escapeHtml(s.detail || '')}</div></li>`).join('') + '</ol>' : '<div>No suggestions available.</div>'}
  </div>

  <h2>Polygon Coordinates</h2>
  <div class="box">
    ${coords ? `<pre>${escapeHtml(JSON.stringify(coords, null, 2))}</pre>` : '<div>No polygon coordinates available.</div>'}
  </div>
</body></html>`;
}

function _safeReportFileStamp() {
  // YYYY-MM-DD -> YYYYMMDD
  try { return new Date().toISOString().slice(0, 10).replaceAll('-', ''); } catch { return 'report'; }
}

async function downloadDashboardPDF() {
  const btn = document.getElementById('download-pdf-btn');
  if (!btn) return;

  _setPdfBtnState(btn, 'busy');

  try {
    const payload = getDashboardExportPayload();

    // Try jsPDF first (local bundle). If it is missing/empty or CSP blocks it, fall back.
    try {
      await ensureJsPDFLoaded();
      const { jsPDF } = window.jspdf;

      const doc = new jsPDF({ unit: 'pt', format: 'a4' });
      const margin = 40;
      const pageWidth = doc.internal.pageSize.getWidth();
      const pageHeight = doc.internal.pageSize.getHeight();
      const maxWidth = pageWidth - margin * 2;

      let y = 50;

      const ensureSpace = (needed = 20) => {
        if (y + needed > pageHeight - 60) {
          doc.addPage();
          y = 50;
        }
      };

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(16);
      doc.text('SmartScape — Region Report', margin, y);
      y += 18;

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(10);
      doc.text(`Generated at: ${payload.generated_at}`, margin, y);
      y += 20;

      // Key metrics
      ensureSpace(20);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(12);
      doc.text('Key Metrics', margin, y);
      y += 14;

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(10);

      const km = payload.key_metrics || {};
      const kmLines = [
        `Climate score: ${km.climate_score}`,
        `UHI risk: ${km.uhi_risk}`,
        `Flood risk: ${km.flood_risk}`,
        `Model output: ${km.model_output}`,
        `Centroid: ${km.centroid}`,
      ];

      for (const line of kmLines) {
        ensureSpace(22);
        const wrapped = doc.splitTextToSize(line, maxWidth);
        doc.text(wrapped, margin, y);
        y += wrapped.length * 12;
      }

      y += 10;

      // Suggestions
      ensureSpace(24);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(12);
      doc.text('AI Suggestions', margin, y);
      y += 14;

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(10);

      const sugg = Array.isArray(payload.ai_suggestions) ? payload.ai_suggestions : [];
      if (!sugg.length) {
        ensureSpace(20);
        doc.text('No suggestions available.', margin, y);
        y += 12;
      }

      sugg.forEach((s, idx) => {
        const title = String(s.title || `Suggestion ${idx + 1}`).trim();
        const detail = String(s.detail || '').trim();

        ensureSpace(24);
        doc.setFont('helvetica', 'bold');
        const tWrapped = doc.splitTextToSize(`${idx + 1}. ${title}`, maxWidth);
        doc.text(tWrapped, margin, y);
        y += tWrapped.length * 12;

        if (detail) {
          doc.setFont('helvetica', 'normal');
          ensureSpace(20);
          const dWrapped = doc.splitTextToSize(detail, maxWidth);
          doc.text(dWrapped, margin + 10, y);
          y += dWrapped.length * 12;
        }

        y += 6;
      });

      // Coordinates
      ensureSpace(24);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(12);
      doc.text('Polygon Coordinates', margin, y);
      y += 14;

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);

      const coordsTxt = payload.polygon_coordinates ? JSON.stringify(payload.polygon_coordinates) : null;
      const coordsLines = coordsTxt ? doc.splitTextToSize(coordsTxt, maxWidth) : ['No polygon coordinates available.'];
      for (const l of coordsLines) {
        ensureSpace(14);
        doc.text(l, margin, y);
        y += 11;
      }

      const stamp = _safeReportFileStamp();
      doc.save(`smartscape_report_${stamp}.pdf`);
      return;

    } catch (pdfErr) {
      console.warn('[pdf] jsPDF failed/unavailable; using server PDF export', pdfErr);
    }

    // Fallback: server-generated PDF (no popups, no CSP/eval)
    {
      const res = await fetch('/api/export-dashboard-pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(`Server PDF export failed (${res.status}) ${txt}`);
      }

      const blob = await res.blob();
      const stamp = _safeReportFileStamp();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `smartscape_report_${stamp}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    }

  } catch (e) {
    console.error('PDF export failed', e);
    alert(`Export failed: ${e?.message || e}`);
  } finally {
    _setPdfBtnState(btn, 'idle');
  }
}

function attachDashboardPdfHandler() {
  const btn = document.getElementById('download-pdf-btn');
  if (!btn) return;
  if (btn.dataset.boundPdf === '1') return;
  btn.dataset.boundPdf = '1';

  btn.addEventListener('click', (ev) => {
    ev.preventDefault();
    downloadDashboardPDF();
  });
}

// Attach handler (no delegation; keep it simple and predictable)
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', attachDashboardPdfHandler);
} else {
  attachDashboardPdfHandler();
}

// ---- Save hazard map (Dashboard) ----
async function saveHazardMapFromDashboard() {
  const btn = document.getElementById('save-hazard-map-btn');
  if (!btn) return;

  // Pre-open tab to avoid popup blockers
  const popup = window.open('about:blank', '_blank', 'noopener,noreferrer');
  if (popup) {
    try {
      popup.document.write('<!doctype html><html><body style="font-family:system-ui;padding:12px;">Saving hazard map…</body></html>');
      popup.document.close();
    } catch {
      // ignore cross-origin / browser restrictions
    }
  }

  btn.disabled = true;
  const oldText = btn.textContent;
  btn.textContent = 'Saving…';

  try {
    // Prefer the stored region object from selector->dashboard flow
    const get = (k) => sessionStorage.getItem(k) ?? localStorage.getItem(k);
    const resultRaw = get('smartscape_result');
    const result = resultRaw ? (() => { try { return JSON.parse(resultRaw); } catch { return null; } })() : null;
    const region = result?.region;

    if (!region || (String(region.type) !== 'Polygon' && String(region.type) !== 'Point')) {
      throw new Error('No saved region found. Go to Analyze, draw a region, then open Dashboard.');
    }

    const res = await fetch('/api/save-hazard-map', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ region }),
    });

    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`save-hazard-map ${res.status}: ${txt}`);
    }

    const data = await res.json();
    const url = data?.url;
    if (!url) throw new Error('Save succeeded but no URL was returned.');

    // Navigate the pre-opened tab if possible; otherwise fall back
    if (popup && !popup.closed) {
      popup.location.href = url;
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  } catch (e) {
    console.error('Save hazard map failed', e);

    // If we opened a tab, show the error there too
    if (popup && !popup.closed) {
      try {
        popup.document.body.innerHTML = `<pre style="white-space:pre-wrap;font-family:ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, Liberation Mono, Courier New, monospace;">Save hazard map failed:\n${String(e?.message || e)}</pre>`;
      } catch {
        // ignore
      }
    }

    alert(`Save hazard map failed: ${e?.message || e}`);
  } finally {
    btn.disabled = false;
    btn.textContent = oldText;
  }
}

function attachDashboardSaveMapHandler() {
  const btn = document.getElementById('save-hazard-map-btn');
  if (!btn) return;
  btn.addEventListener('click', () => {
    saveHazardMapFromDashboard();
  });
}

// Removed legacy random-record prediction injection block; dashboard is driven by polygon hazard results.

// ---- Buildability Planner (new UI) ----
function setBuildabilityStatus(msg, isError = false) {
  const el = document.getElementById('buildability-status');
  if (!el) return;
  el.textContent = msg || '—';
  el.style.color = isError ? '#fecaca' : '#e2e8f0';
}

function loadDashboardRegionPolygon() {
  const get = (k) => sessionStorage.getItem(k) ?? localStorage.getItem(k);
  const resultRaw = get('smartscape_result');
  const result = resultRaw ? (() => { try { return JSON.parse(resultRaw); } catch { return null; } })() : null;
  const region = result?.region;
  if (!region || String(region.type) !== 'Polygon') return null;
  return region;
}

function getThresholdsFromUI() {
  const a = Number(document.getElementById('thr-buildable')?.value ?? '0.5');
  const b = Number(document.getElementById('thr-nonbuildable')?.value ?? '0.7');
  return {
    buildable_max: Number.isFinite(a) ? a : 0.5,
    nonbuildable_min: Number.isFinite(b) ? b : 0.7,
  };
}

async function dashboardComputeZones() {
  const btn = document.getElementById('compute-zones-btn');
  if (btn) btn.disabled = true;
  setBuildabilityStatus('Computing zones…');

  try {
    const region = loadDashboardRegionPolygon();
    if (!region) throw new Error('No polygon found. Go to Analyze and draw a polygon first.');

    const { buildable_max, nonbuildable_min } = getThresholdsFromUI();

    const res = await fetch('/api/buildability-zones', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ region, buildable_max, nonbuildable_min })
    });
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();

    // Store for later (PDF/report/placement)
    try { sessionStorage.setItem('smartscape_buildability_zones', JSON.stringify(data)); } catch {}

    const meta = data?.meta;
    const n = meta?.n_points;
    setBuildabilityStatus(`Zones ready${Number.isFinite(Number(n)) ? ` (points: ${n})` : ''}`);

    // We render zones by switching the iframe to a saved Folium report if desired.
    // For now we keep the heatmap view and rely on “Suggest Placement” report for visualization.
  } catch (e) {
    console.error('compute zones failed', e);
    setBuildabilityStatus(`Failed: ${e?.message || e}`, true);
    alert(`Compute zones failed: ${e?.message || e}`);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function getStoredBuildingPlanGeoJSON() {
  const keys = ['smartscape_building_plan_geojson'];
  for (const k of keys) {
    const v1 = sessionStorage.getItem(k);
    if (v1) {
      try { return JSON.parse(v1); } catch (e) {}
    }
    const v2 = localStorage.getItem(k);
    if (v2) {
      try { return JSON.parse(v2); } catch (e) {}
    }
  }
  return null;
}

async function readBuildingPlanFromUIOrStorage() {
  const fileInput = document.getElementById('building-geojson');

  // Prefer explicit upload if present
  if (fileInput && fileInput.files && fileInput.files.length > 0) {
    const file = fileInput.files[0];
    const text = await file.text();
    return JSON.parse(text);
  }

  // Otherwise, use shape drawn in selector.html if available
  const stored = getStoredBuildingPlanGeoJSON();
  if (stored) return stored;

  return null;
}

async function dashboardSuggestPlacement() {
  const btn = document.getElementById('suggest-placement-btn');
  if (btn) btn.disabled = true;
  setBuildabilityStatus('Suggesting placement…');

  const reportLink = document.getElementById('open-plan-report');
  const planSummary = document.getElementById('plan-summary');

  try {
    const region = loadDashboardRegionPolygon();
    if (!region) throw new Error('No polygon found. Go to Analyze and draw a polygon first.');

    const geoInput = document.getElementById('building-geojson');
    const plan = await readBuildingPlanFromUIOrStorage();
    if (!plan) throw new Error('Upload a GeoJSON file for the building plan first.');

    const { buildable_max, nonbuildable_min } = getThresholdsFromUI();
    const n_candidates = Number(document.getElementById('plan-candidates')?.value ?? '300');
    const rotation_step_deg = Number(document.getElementById('plan-rotation-step')?.value ?? '15');

    // Some backend versions expose this endpoint under a different path.
    // Try the canonical one first, then fall back.
    const endpointCandidates = [
      '/api/suggest-building-placement',
      '/api/building-placement',
      '/api/suggest-placement',
    ];

    let res = null;
    for (const ep of endpointCandidates) {
      const r = await fetch(ep, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          region,
          building_plan: plan,
          buildable_max,
          nonbuildable_min,
          n_candidates: Number.isFinite(n_candidates) ? n_candidates : 300,
          rotation_step_deg: Number.isFinite(rotation_step_deg) ? rotation_step_deg : 15,
        })
      });

      // If the endpoint doesn't exist, try the next one.
      if (r.status === 404) continue;

      res = r;
      break;
    }

    if (!res) throw new Error('No placement endpoint found on backend.');

    if (!res.ok) {
      const txt = await res.text();
      throw new Error(txt);
    }

    const data = await res.json();
    const placements = Array.isArray(data?.placements) ? data.placements : [];

    const top = placements[0];
    if (planSummary) {
      if (top) {
        planSummary.textContent = `Top option avg=${Number(top.avg_risk).toFixed(3)}, p90=${Number(top.p90_risk).toFixed(3)}, max=${Number(top.max_risk).toFixed(3)}.`;
      } else {
        planSummary.textContent = 'No options returned.';
      }
    }

    const url = data?.report?.url;
    if (url && reportLink) {
      reportLink.href = url;
      reportLink.style.display = 'inline';
      reportLink.textContent = 'Open report';

      // also show it in the iframe for an immediate visual
      const foliumFrame = document.getElementById('folium-map');
      if (foliumFrame) {
        foliumFrame.removeAttribute('srcdoc');
        foliumFrame.src = url;
      }
    }

    setBuildabilityStatus('Placement suggested ✓');
  } catch (e) {
    console.error('suggest placement failed', e);
    setBuildabilityStatus(`Failed: ${e?.message || e}`, true);
    alert(`Suggest placement failed: ${e?.message || e}`);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function dashboardClearBuildability() {
  try { sessionStorage.removeItem('smartscape_buildability_zones'); } catch {}
  const reportLink = document.getElementById('open-plan-report');
  if (reportLink) {
    reportLink.style.display = 'none';
    reportLink.href = '#';
  }
  const planSummary = document.getElementById('plan-summary');
  if (planSummary) planSummary.textContent = 'Upload a GeoJSON polygon of the proposed building footprint.';
  setBuildabilityStatus('Cleared');

  // restore default heatmap view
  const foliumFrame = document.getElementById('folium-map');
  const region = loadDashboardRegionPolygon();
  if (foliumFrame && region) {
    const regionParam = encodeURIComponent(JSON.stringify(region));
    foliumFrame.src = `/api/polygon-hazard-folium?region=${regionParam}`;
  }
}

function attachDashboardBuildabilityHandlers() {
  const zonesBtn = document.getElementById('compute-zones-btn');
  const clearBtn = document.getElementById('clear-zones-btn');
  const suggestBtn = document.getElementById('suggest-placement-btn');

  // Only on dashboard
  if (!zonesBtn && !clearBtn && !suggestBtn) return;

  if (zonesBtn) zonesBtn.addEventListener('click', dashboardComputeZones);
  if (clearBtn) clearBtn.addEventListener('click', dashboardClearBuildability);
  if (suggestBtn) suggestBtn.addEventListener('click', dashboardSuggestPlacement);

  setBuildabilityStatus('Ready');

  // Improve UX: if a plan exists from selector.html, communicate it.
  try {
    const stored = getStoredBuildingPlanGeoJSON();
    if (stored) {
      setPlanSummary('A building plan is already available (drawn in selector). You can still upload a different one to override it.');
    }
  } catch (e) {}

  const fileInput = document.getElementById('building-geojson');
  fileInput?.addEventListener('change', async () => {
    // On upload, validate early against region bbox
    const region = loadDashboardRegionPolygon();
    if (!region) return;

    try {
      const g = await readBuildingPlanFromUIOrStorage();
      if (!g) return;
      const v = validatePlanAgainstRegionBBox(region, g);
      setPlanSummary(v.ok ? 'Uploaded building plan looks compatible (bbox check passed).' : v.message);
    } catch (e) {
      setPlanSummary('Invalid GeoJSON file.');
    }
  });
}

// Attach Buildability Planner handlers
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', attachDashboardBuildabilityHandlers);
} else {
  attachDashboardBuildabilityHandlers();
}

// ---- Utility functions for Buildability Planner ----
function polygonBBoxLatLng(coordsLatLng) {
  // coordsLatLng: [[lat,lng], ...]
  let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
  for (const [lat, lng] of coordsLatLng) {
    minLat = Math.min(minLat, lat);
    maxLat = Math.max(maxLat, lat);
    minLng = Math.min(minLng, lng);
    maxLng = Math.max(maxLng, lng);
  }
  return { minLat, maxLat, minLng, maxLng };
}

function geojsonPolygonBBoxLngLat(featureOrGeom) {
  // Returns bbox in lng/lat
  const geom = featureOrGeom?.type === 'Feature' ? featureOrGeom.geometry : featureOrGeom;
  if (!geom) return null;

  // Support FeatureCollection by taking first polygon-like feature
  if (featureOrGeom?.type === 'FeatureCollection') {
    const f = (featureOrGeom.features || []).find(ff => {
      const g = ff?.geometry;
      return g && (g.type === 'Polygon' || g.type === 'MultiPolygon');
    });
    return f ? geojsonPolygonBBoxLngLat(f) : null;
  }

  let rings = [];
  if (geom.type === 'Polygon') {
    rings = geom.coordinates?.[0] || [];
  } else if (geom.type === 'MultiPolygon') {
    rings = geom.coordinates?.[0]?.[0] || [];
  } else {
    return null;
  }

  let minLng = Infinity, maxLng = -Infinity, minLat = Infinity, maxLat = -Infinity;
  for (const pt of rings) {
    const lng = pt?.[0];
    const lat = pt?.[1];
    if (typeof lng !== 'number' || typeof lat !== 'number') continue;
    minLng = Math.min(minLng, lng);
    maxLng = Math.max(maxLng, lng);
    minLat = Math.min(minLat, lat);
    maxLat = Math.max(maxLat, lat);
  }
  if (!isFinite(minLng) || !isFinite(minLat)) return null;
  return { minLng, maxLng, minLat, maxLat };
}

function bboxContains(outer, inner) {
  return outer.minLat <= inner.minLat && outer.maxLat >= inner.maxLat && outer.minLng <= inner.minLng && outer.maxLng >= inner.maxLng;
}

function setPlanSummary(msg) {
  const el = document.getElementById('plan-summary');
  if (el) el.textContent = msg;
}

function validatePlanAgainstRegionBBox(region, buildingGeojson) {
  // Lightweight check: plan bbox must be within region bbox.
  // (Not exact containment, but catches obvious wrong uploads.)
  if (!region || region.type !== 'Polygon') return { ok: true, message: '' };
  const regionB = polygonBBoxLatLng(region.coordinates);
  const planB = geojsonPolygonBBoxLngLat(buildingGeojson);
  if (!planB) return { ok: false, message: 'Building plan must be a GeoJSON Polygon / MultiPolygon.' };

  // region bbox is lat/lng; plan bbox is lng/lat, normalize
  const planB_latlng = { minLat: planB.minLat, maxLat: planB.maxLat, minLng: planB.minLng, maxLng: planB.maxLng };
  const ok = bboxContains(regionB, planB_latlng);
  return ok
    ? { ok: true, message: 'Building plan looks compatible with the selected region (bbox check passed).' }
    : { ok: false, message: 'Building plan appears outside the selected region (bbox check failed). If your plan is local coordinates, re-export it as lat/lng GeoJSON.' };
}
