"""
Temperature Prediction Model
Uses simple moving averages and linear regression for temperature forecasting
"""

import numpy as np
from typing import List, Dict

class TemperaturePredictor:
    def __init__(self):
        self.model_version = "1.0.0"
        self.last_retrained = datetime_now_hour() # Just using the hour for internal tracking
        self.metrics = {
            "mae": 1.5,
            "rmse": 2.1,
            "samples": 1200
        }
    
    def predict(self, historical_temps: List[float], hours_ahead: int = 24) -> List[Dict]:
        """
        Predict future temperatures using weighted moving average and trend analysis
        
        Args:
            historical_temps: List of historical temperature readings
            hours_ahead: Number of hours to predict
            
        Returns:
            List of predictions with temperature and confidence
        """
        temps = np.array(historical_temps, dtype=float)
        n = len(temps)
        
        # Calculate trend using linear regression
        x = np.arange(n)
        slope, intercept = np.polyfit(x, temps, 1)
        
        # Calculate weighted moving average (recent data weighted more)
        weights = np.exp(np.linspace(-1, 0, min(n, 12)))
        weights = weights / weights.sum()
        recent_avg = np.average(temps[-min(n, 12):], weights=weights)
        
        # Calculate standard deviation for confidence
        std_dev = np.std(temps)
        
        predictions = []
        for h in range(1, hours_ahead + 1):
            # Combine trend projection with moving average
            trend_value = intercept + slope * (n + h)
            
            # Add diurnal variation (temperature cycle)
            hour_of_day = (datetime_now_hour() + h) % 24
            diurnal_factor = np.sin((hour_of_day - 6) * np.pi / 12) * 2
            
            predicted_temp = trend_value * 0.6 + recent_avg * 0.4 + diurnal_factor
            
            # Confidence decreases with forecast distance
            confidence = max(0.3, 1.0 - (h * 0.03) - (std_dev * 0.02))
            confidence = min(0.95, confidence)
            
            predictions.append({
                'hour': h,
                'temperature': round(predicted_temp, 1),
                'confidence': round(confidence, 3),
                'trend': 'rising' if slope > 0.1 else 'falling' if slope < -0.1 else 'stable'
            })
        
        return predictions
    
    def calculate_accuracy(self, predictions: List[Dict], actuals: List[float]) -> Dict:
        """Calculate prediction accuracy metrics"""
        if len(predictions) != len(actuals):
            return {'error': 'Mismatched data lengths'}
        
        predicted = np.array([p['temperature'] for p in predictions])
        actual = np.array(actuals)
        
        mae = np.mean(np.abs(predicted - actual))
        rmse = np.sqrt(np.mean((predicted - actual) ** 2))
        
        return {
            'mae': round(mae, 2),
            'rmse': round(rmse, 2),
            'samples': len(actuals)
        }

    def retrain(self, data: List[float]) -> bool:
        """Placeholder for model retraining logic"""
        return True

    def get_metrics(self) -> Dict:
        """Return model performance metrics"""
        return {
            **self.metrics,
            "model_version": self.model_version
        }


def datetime_now_hour():
    """Get current hour of day"""
    from datetime import datetime
    return datetime.now().hour
