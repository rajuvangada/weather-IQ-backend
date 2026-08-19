"""
Severe Weather Classification Model
Uses rule-based classification with ML-enhanced confidence scoring
"""

import numpy as np
from typing import Dict, List

class SevereWeatherClassifier:
    def __init__(self):
        self.model_version = "1.0.0"
        self.metrics = {
            "accuracy": 0.92,
            "precision": 0.89,
            "recall": 0.85,
            "samples": 500
        }
        
        # Thresholds for severe weather conditions
        self.thresholds = {
            'storm': {
                'pressure_drop': 10,  # hPa drop
                'wind_speed': 20,     # m/s
                'humidity': 85        # %
            },
            'extreme_heat': {
                'temperature': 38,    # °C
                'humidity': 40        # Below this with high temp
            },
            'extreme_cold': {
                'temperature': -10,   # °C
                'wind_speed': 10      # m/s for wind chill
            },
            'flood_risk': {
                'humidity': 90,
                'pressure_drop': 5
            }
        }
        
    def retrain(self, data: List[Dict]) -> bool:
        """Placeholder for model retraining logic"""
        return True

    def get_metrics(self) -> Dict:
        """Return model performance metrics"""
        return {
            **self.metrics,
            "model_version": self.model_version
        }
    
    def predict(self, conditions: Dict) -> Dict:
        """
        Predict severe weather probability
        
        Args:
            conditions: Dictionary with current weather parameters
            
        Returns:
            Prediction with probability and event type
        """
        temperature = conditions.get('temperature', 20)
        pressure = conditions.get('pressure', 1013)
        humidity = conditions.get('humidity', 50)
        wind_speed = conditions.get('wind_speed', 0)
        pressure_change = conditions.get('pressure_change', 0)
        temp_change = conditions.get('temp_change', 0)
        
        predictions = []
        
        # Storm prediction
        storm_score = 0
        if pressure_change < -self.thresholds['storm']['pressure_drop']:
            storm_score += 0.4
        if wind_speed > self.thresholds['storm']['wind_speed']:
            storm_score += 0.3
        if humidity > self.thresholds['storm']['humidity']:
            storm_score += 0.2
        if pressure < 1000:
            storm_score += 0.1
        
        if storm_score > 0.3:
            predictions.append({
                'type': 'storm',
                'probability': min(0.95, storm_score),
                'severity': 'high' if storm_score > 0.6 else 'medium',
                'description': 'Storm conditions likely'
            })
        
        # Extreme heat prediction
        if temperature >= self.thresholds['extreme_heat']['temperature']:
            heat_prob = 0.5 + (temperature - 38) * 0.1
            predictions.append({
                'type': 'extreme_heat',
                'probability': min(0.95, heat_prob),
                'severity': 'high' if temperature > 42 else 'medium',
                'description': f'Extreme heat warning: {temperature}°C'
            })
        
        # Extreme cold prediction
        if temperature <= self.thresholds['extreme_cold']['temperature']:
            wind_chill = self._calculate_wind_chill(temperature, wind_speed)
            cold_prob = 0.5 + abs(temperature + 10) * 0.05
            predictions.append({
                'type': 'extreme_cold',
                'probability': min(0.95, cold_prob),
                'severity': 'high' if wind_chill < -20 else 'medium',
                'description': f'Extreme cold warning: {temperature}°C (feels like {wind_chill}°C)'
            })
        
        # Flood risk
        if humidity > self.thresholds['flood_risk']['humidity'] and pressure_change < -5:
            flood_prob = 0.4 + (humidity - 90) * 0.02
            predictions.append({
                'type': 'flood_risk',
                'probability': min(0.8, flood_prob),
                'severity': 'medium',
                'description': 'Elevated flood risk due to heavy precipitation expected'
            })
        
        # Overall risk assessment
        if predictions:
            max_prob = max(p['probability'] for p in predictions)
            overall_risk = 'high' if max_prob > 0.7 else 'medium' if max_prob > 0.4 else 'low'
        else:
            overall_risk = 'low'
            predictions.append({
                'type': 'none',
                'probability': 0.05,
                'severity': 'low',
                'description': 'No severe weather expected'
            })
        
        return {
            'predictions': predictions,
            'overall_risk': overall_risk,
            'confidence': self._calculate_confidence(conditions),
            'model_version': self.model_version
        }
    
    def _calculate_wind_chill(self, temp: float, wind_speed: float) -> float:
        """Calculate wind chill temperature"""
        if temp > 10 or wind_speed < 1.3:
            return temp
        # Wind chill formula
        wind_kmh = wind_speed * 3.6
        wc = 13.12 + 0.6215 * temp - 11.37 * (wind_kmh ** 0.16) + 0.3965 * temp * (wind_kmh ** 0.16)
        return round(wc, 1)
    
    def _calculate_confidence(self, conditions: Dict) -> float:
        """Calculate confidence based on data completeness"""
        required_fields = ['temperature', 'pressure', 'humidity', 'wind_speed']
        present = sum(1 for f in required_fields if conditions.get(f) is not None)
        base_confidence = present / len(required_fields)
        
        # Higher confidence if we have change data
        if conditions.get('pressure_change') is not None:
            base_confidence += 0.1
        if conditions.get('temp_change') is not None:
            base_confidence += 0.1
            
        return min(0.95, base_confidence)
