import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createContext, runInContext } from "node:vm";

const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");

function extract(start, end) {
  const first = html.indexOf(start);
  const last = html.indexOf(end, first);
  assert.ok(first >= 0 && last > first);
  return html.slice(first, last);
}

function setup() {
  const handlers = {};
  const classes = () => ({
    add() {},
    toggle() {},
    remove() {},
  });
  const element = () => ({ classList: classes(), textContent: "", innerHTML: "" });
  const layer = () => ({
    addTo() {},
    removeFrom() {},
    setStyle() {},
    setLatLng() {},
    setPopupContent() {},
    setTooltipContent() {},
    setLatLngs(points) { this.points = points; },
  });
  const context = {
    currentWorkspaceMode: "flight",
    currentSimMinute: 4,
    isPlaying: true,
    flightHasStarted: true,
    pendingPrompt: { entry: { time_minute: 4 } },
    pausedForPrompt: true,
    previousFlightEntrySnapshot: { score: 60 },
    activeManeuverPlan: { title: "Divert" },
    activeHoldingPlan: { startMinute: 4, endMinute: 10, waypoints: [] },
    decisionEventHistory: [{ minute: 4 }],
    decidedTriggersByMinute: new Map([["hazard", 4]]),
    trailByMinute: new Map([[4, { lat: 28, lon: -81 }]]),
    lastAssessment: { simulation: { total_flight_minutes: 20, timeline: [{}] } },
    originPoint: { lat: 28, lon: -82 },
    destPoint: { lat: 29, lon: -81, name: "Destination" },
    selectedAircraft: "aircraft",
    cruiseAltitude: 3500,
    weatherEvents: [{ id: "WX-1" }],
    assessmentRequestId: 0,
    assessmentInProgress: false,
    timeSlider: { value: 4 },
    timeReadout: element(),
    stepSummary: element(),
    flightTelemetryStrip: element(),
    timelinePanelTitle: element(),
    timelinePlaybackHint: element(),
    decisionPromptPanel: element(),
    weatherModeBtn: element(),
    flightModeBtn: element(),
    weatherProbeReadout: element(),
    pinSummaryToggleBtn: {
      ...element(),
      getAttribute() { return "true"; },
      setAttribute() {},
    },
    weatherPointReadout: element(),
    playSimBtn: element(),
    resetFlightBtn: { addEventListener(type, fn) { handlers.reset = fn; } },
    replayFlightBtn: element(),
    output: element(),
    briefingBtn: element(),
    briefingOutput: element(),
    originMarker: layer(),
    destMarker: layer(),
    routeLine: layer(),
    flownTrailLine: layer(),
    aircraftMarker: layer(),
    weatherProbeMarker: layer(),
    rerouteOverlayGroup: { count: 2, clearLayers() { this.count = 0; } },
    map: { closePopup() {}, hasLayer() { return false; }, removeLayer() {} },
    document: {
      body: { classList: classes() },
      getElementById(id) {
        if (id === "clearCanvasBtn") {
          return { addEventListener(type, fn) { handlers.clear = fn; } };
        }
        return element();
      },
      querySelectorAll() { return []; },
    },
    stopPlayback() { context.isPlaying = false; },
    setPickMode() {},
    setEndpointMarkersVisible() {},
    recordTrailPoint(minute, point) { context.trailByMinute.set(minute, point); },
    renderDecisionEventLog() {},
    renderPreflightAndManeuverCards() {},
    renderWeatherProductSummary() {},
    renderCorridorAndCloudLayers() {},
    renderStatewideMinute() {},
    loadStatewideWeather() {},
    updateQuickStatus() {},
    updateAircraftMarkerAtTime() {
      context.flownTrailLine.setLatLngs([[28, -82]]);
      context.rerouteOverlayGroup.count = 1;
      context.pendingPrompt = { entry: { time_minute: 0 } };
      context.decisionEventHistory.push({ minute: 0 });
    },
  };
  createContext(context);
  runInContext(extract(
    "    function resetBranchedFlightState() {",
    "    function renderDecisionEventLog() {"
  ), context);
  runInContext(extract(
    "    function setWorkspaceMode(mode) {",
    "    async function loadStatewideWeather() {"
  ), context);
  return { context, handlers };
}

function assertClean(context) {
  assert.equal(context.isPlaying, false);
  assert.equal(context.currentSimMinute, 0);
  assert.equal(context.timeSlider.value, 0);
  assert.equal(context.flownTrailLine.points.length, 0);
  assert.equal(context.rerouteOverlayGroup.count, 0);
  assert.equal(context.pendingPrompt, null);
  assert.equal(context.pausedForPrompt, false);
  assert.equal(context.activeManeuverPlan, null);
  assert.equal(context.activeHoldingPlan, null);
  assert.equal(context.decisionEventHistory.length, 0);
}

test("live weather reset control and timeline status avoid stale positioning text", () => {
  assert.match(html, /id="returnLiveWeatherBtn"/);
  assert.match(html, /Return to Live Weather/);
  assert.match(html, /weatherEvents = \[\]/);
  assert.match(html, /Interactive timeline ready with \$\{timelineCount\} time points\./);
  assert.doesNotMatch(html, /time points below/);
});

test("public UI keeps compact title notices and populatable assessment cards", () => {
  assert.match(html, /class="title-notices"/);
  assert.match(html, /PAVE \/ Preflight Flight Risk Assessment \(FRAT\)/);
  assert.match(html, /id="output"/);
  assert.match(html, /id="fratCard"/);
  assert.doesNotMatch(html, /Preflight FRAT \(Auto-Filled\)/);
});

test("briefing formatter strips Markdown headings and renders the assessment title", () => {
  assert.ok(html.includes('.replace(/^\\s{0,3}#{1,6}\\s*/gm, "")'));
  assert.match(html, /Flight Risk Assessment Summary/);
});

test("legacy demo buttons are removed and live frame reuse is enabled", () => {
  assert.doesNotMatch(html, /Space Coast Demo/);
  assert.doesNotMatch(html, /Overlapping Cells Demo/);
  assert.doesNotMatch(html, /Three-Cell Mixed Demo/);
  assert.match(html, /Loading live Florida weather shading/);
  assert.match(html, /while \(weatherFrameCache\.size > 20\)/);
});

test("flight setup controls collapse with a shared map viewport control", () => {
  assert.match(html, /id="setupControlsPanel"/);
  assert.match(html, /id="toggleSetupControlsBtn"/);
  assert.match(html, /body\.setup-collapsed #setupControlsPanel/);
  assert.match(html, /body\.setup-collapsed \.map-timeline-layout > #map/);
  assert.match(html, /body\.workspace-weather #toggleSetupControlsBtn/);
});

test("aircraft dropdowns retain resilience labels and custom configs can close or remove", () => {
  assert.match(html, /closeCustomAircraftPanelBtn/);
  assert.match(html, /removeCustomAircraftPreset/);
  assert.match(html, /Resilience \$\{resilience\}\/100/);
  assert.doesNotMatch(html, /\$\{name\} \$\{rating\}.*Risk \$\{entry\.riskScore\}/);
});

test("shader requests use the faster coarse grid and debounce vehicle changes", () => {
  assert.match(html, /const GRID_SPACING_DEG = 0\.18/);
  assert.match(html, /function scheduleStatewideWeatherLoad/);
  assert.match(html, /scheduleStatewideWeatherLoad\(\)/);
});

test("full reset and canvas clear remove flight graphics without losing setup", () => {
  for (const action of ["reset", "clear"]) {
    const { context, handlers } = setup();
    handlers[action]();
    assertClean(context);
    assert.equal(context.selectedAircraft, "aircraft");
    assert.equal(context.cruiseAltitude, 3500);
    assert.equal(context.originPoint.lon, -82);
    assert.equal(context.destPoint.lon, -81);
    assert.equal(context.weatherEvents[0].id, "WX-1");
  }
});

test("mode switches reset playback and do not restore transient graphics", () => {
  const { context } = setup();
  context.setWorkspaceMode("weather");
  assertClean(context);
  assert.equal(context.timeSlider.max, 90);
  context.setWorkspaceMode("flight");
  assertClean(context);
  assert.equal(context.timeSlider.max, 20);
  assert.equal(context.weatherEvents[0].id, "WX-1");
});

test("clearing during an assessment invalidates the pending and previous results", () => {
  const { context, handlers } = setup();
  context.assessmentInProgress = true;
  handlers.clear();
  assertClean(context);
  assert.equal(context.assessmentRequestId, 1);
  assert.equal(context.lastAssessment, null);
  assert.equal(context.playSimBtn.disabled, true);
  assert.match(context.output.textContent, /Assessment canceled/);
  assert.equal(context.weatherEvents[0].id, "WX-1");
});
