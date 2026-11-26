from fastapi import FastAPI
from pydantic import BaseModel
from typing import Optional
from risk_engine import (
    AircraftProfile, AIRCRAFT_PRESETS, STORM_PRESETS, compute_segment_risk
)

app = FastAPI(title="Florida AAM Weather Risk Guard")

class AssessmentRequest(BaseModel):
    aircraft_preset: str = "evtol_joby"
    custom_aircraft: Optional[AircraftProfile] = None
    storm_preset: str = "medium"
    route_distance_nm: float = 35.0
    flight_heading_deg: float = 65.0
    data_age_minutes: int = 5

@app.get("/")
def health_check():
    return {
        "status": "online",
        "service": "Florida AAM Weather Risk Guard",
        "available_aircraft": list(AIRCRAFT_PRESETS.keys()),
        "available_storms": list(STORM_PRESETS.keys())
    }

@app.post("/api/assess")
def assess_flight(req: AssessmentRequest):
    aircraft = req.custom_aircraft or AIRCRAFT_PRESETS.get(req.aircraft_preset, AIRCRAFT_PRESETS["evtol_joby"])
    weather = STORM_PRESETS.get(req.storm_preset) or {
        "wspd": 8, "wgst": 12, "wdir": 110, "visib": 10.0, "ceiling_ft": 6000, "wxString": ""
    }

    risk_result = compute_segment_risk(
        aircraft=aircraft,
        weather=weather,
        route_distance_nm=req.route_distance_nm,
        flight_heading_deg=req.flight_heading_deg,
        data_age_minutes=req.data_age_minutes
    )

    return {
        "aircraft": aircraft.model_dump(),
        "is_simulated": req.storm_preset != "live",
        "storm_label": weather.get("label", "Live Baseline"),
        "risk": risk_result
    }