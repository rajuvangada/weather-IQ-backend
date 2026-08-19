"""
Wind Pattern Prediction Model
Predicts wind speed and direction changes
"""

import numpy as np
from typing import List, Dict
from datetime import datetime

class WindPredictor:
    def __init__(self):
        self.model_version = "1.0.0"
        self.last_retrained = datetime.now()
        self.metrics = {
            "mae_speed": 1.2,
            "mae_direction": 15.0,
            "samples": 850
        }

    def predict(self, history: List[Dict]) -> Dict:
        """
        Predict wind changes
        
        Args:
            history: Recent wind speed and direction readings
            
        Returns:
            Dictionary with predicted changes
        """
        if not history:
            return {"error": "Insufficient data"}
            
        speeds = [h.get('speed', 0) for h in history]
        directions = [h.get('direction', 0) for h in history]
        
        # Simplified trend analysis
        current_speed = speeds[-1]
        avg_speed = np.mean(speeds)
        speed_trend = "increasing" if current_speed > avg_speed else "decreasing"
        
        # Predict next hour speed (simple linear extrapolation + some noise)
        slope = np.polyfit(range(len(speeds)), speeds, 1)[0]
        predicted_speed = max(0, current_speed + slope)
        
        return {
            "current_speed": current_speed,
            "predicted_speed": round(predicted_speed, 1),
            "speed_trend": speed_trend,
            "direction_rotation": "clockwise" if directions[-1] > directions[0] else "counter-clockwise",
            "confidence": 0.75,
            "model_version": self.model_version
        }

    def retrain(self, data: List[Dict]) -> bool:
        """Placeholder for model retraining logic"""
        self.last_retrained = datetime.now()
        return True

    def get_metrics(self) -> Dict:
        """Return model performance metrics"""
        return {
            **self.metrics,
            "last_retrained": self.last_retrained.isoformat(),
            "model_version": self.model_version
        }
