import math
from pydantic import BaseModel, Field
from typing import Optional, List

class AircraftProfile(BaseModel):
    name: str = Field(..., min_length=1, max_length=60)
    max_gust_kt: int = Field(..., ge=5, le=60)
    max_crosswind_kt: int = Field(..., ge=5, le=45)
    cruise_speed_kt: int = Field(..., ge=20, le=300)
    battery_range_nm: float = Field(..., ge=5, le=500)
    min_reserve_pct: float = Field(default=20.0, ge=10, le=40)
    ifr_certified: bool = True

AIRCRAFT_PRESETS = {
    "evtol_joby": AircraftProfile(
        name="Joby S4 (Tilt-Rotor Air Taxi)",
        max_gust_kt=30, max_crosswind_kt=20, cruise_speed_kt=174, battery_range_nm=130, ifr_certified=True
    ),
    "evtol_archer": AircraftProfile(
        name="Archer Midnight (eVTOL)",
        max_gust_kt=28, max_crosswind_kt=18, cruise_speed_kt=130, battery_range_nm=87, ifr_certified=True
    ),
    "regional_ctol": AircraftProfile(
        name="Regional Electric CTOL (9-Pax)",
        max_gust_kt=38, max_crosswind_kt=25, cruise_speed_kt=175, battery_range_nm=300, ifr_certified=True
    ),
    "cargo_drone": AircraftProfile(
        name="Part 135 Autonomous Cargo UAS",
        max_gust_kt=20, max_crosswind_kt=14, cruise_speed_kt=65, battery_range_nm=40, ifr_certified=False
    ),
}

STORM_PRESETS = {
    "live": None,
    "small": {
        "label": "Small: Sea-Breeze Gusts",
        "wspd": 14, "wgst": 22, "wdir": 90, "visib": 6.0, "ceiling_ft": 3500, "wxString": "VCSH"
    },
    "medium": {
        "label": "Medium: I-4 Squall Line",
        "wspd": 22, "wgst": 34, "wdir": 240, "visib": 2.0, "ceiling_ft": 1200, "wxString": "-TSRA"
    },
    "large": {
        "label": "Large: Severe Microburst Cell",
        "wspd": 30, "wgst": 48, "wdir": 270, "visib": 0.5, "ceiling_ft": 500, "wxString": "+TSRA SQ"
    },
}

def compute_segment_risk(
    aircraft: AircraftProfile,
    weather: dict,
    route_distance_nm: float,
    flight_heading_deg: float,
    data_age_minutes: int
) -> dict:
    # Responsible AI Rule: Stale (>60m) or missing telemetry triggers Safe Hold
    if data_age_minutes > 60 or weather.get("wspd") is None:
        return {
            "score": 100,
            "status": "HOLD (SAFE DEFAULT)",
            "action": "Weather telemetry stale (>60 min) or missing. Default to Ground Hold.",
            "triggers": ["STALE_OR_MISSING_TELEMETRY"],
            "metrics": {"data_age_minutes": data_age_minutes}
        }

    score = 0
    triggers = []

    wind_spd = float(weather["wspd"])
    gust_spd = float(weather.get("wgst") or wind_spd)
    wind_dir = float(weather.get("wdir") or flight_heading_deg)
    vis_sm = float(weather.get("visib", 10.0))
    ceiling_ft = int(weather.get("ceiling_ft", 10000))
    wx = str(weather.get("wxString") or "")

    # Vector math for crosswind & headwind
    angle_rad = math.radians(wind_dir - flight_heading_deg)
    crosswind_kt = round(abs(gust_spd * math.sin(angle_rad)), 1)
    headwind_kt = round(wind_spd * math.cos(angle_rad), 1)

    # 1. Gust & Crosswind Evaluation
    if gust_spd >= aircraft.max_gust_kt:
        score += 45
        triggers.append(f"GUST_EXCEEDS_LIMIT ({gust_spd}kt >= {aircraft.max_gust_kt}kt)")
    elif gust_spd >= aircraft.max_gust_kt * 0.8:
        score += 20
        triggers.append(f"GUST_CAUTION ({gust_spd}kt / {aircraft.max_gust_kt}kt max)")

    if crosswind_kt >= aircraft.max_crosswind_kt:
        score += 35
        triggers.append(f"CROSSWIND_EXCEEDS_LIMIT ({crosswind_kt}kt >= {aircraft.max_crosswind_kt}kt)")

    # 2. Headwind Battery Reserve Burn Calculation
    effective_groundspeed = max(aircraft.cruise_speed_kt - headwind_kt, 15.0)
    adjusted_distance = route_distance_nm * (aircraft.cruise_speed_kt / effective_groundspeed)
    arrival_battery_pct = round(100.0 * (1.0 - (adjusted_distance / aircraft.battery_range_nm)), 1)

    if arrival_battery_pct < aircraft.min_reserve_pct:
        score += 50
        triggers.append(f"BATTERY_RESERVE_BREACH ({arrival_battery_pct}% < {aircraft.min_reserve_pct}% min)")

    # 3. Visibility & Ceiling vs. IFR Capability
    vis_min = 1.0 if aircraft.ifr_certified else 3.0
    ceil_min = 500 if aircraft.ifr_certified else 1000
    if vis_sm < vis_min or ceiling_ft < ceil_min:
        score += 35
        triggers.append(f"BELOW_WEATHER_MINIMUMS ({vis_sm}SM / {ceiling_ft}ft)")

    # 4. Convective Activity Check
    if "TS" in wx or "SQ" in wx or "GR" in wx:
        score += 50
        triggers.append(f"CONVECTIVE_HAZARD ({wx})")

    score = min(score, 100)

    if score <= 30:
        status, action = "GO", "Nominal corridor conditions. Proceed as planned."
    elif score <= 60:
        status, action = "CAUTION", "Monitor gusts/battery burn; verify +15% energy reserve."
    elif score <= 80:
        status, action = "REROUTE / DIVERT", "Corridor limits exceeded. Divert to SunTrax Hub (KLAL)."
    else:
        status, action = "NO-GO / HOLD", "Severe hazard. Immediate Ground Hold / abort departure."

    return {
        "score": score,
        "status": status,
        "action": action,
        "triggers": triggers,
        "metrics": {
            "wind_kt": wind_spd,
            "gust_kt": gust_spd,
            "crosswind_kt": crosswind_kt,
            "headwind_kt": headwind_kt,
            "arrival_battery_pct": arrival_battery_pct,
            "vis_sm": vis_sm,
            "ceiling_ft": ceiling_ft,
            "data_age_minutes": data_age_minutes
        }
    }