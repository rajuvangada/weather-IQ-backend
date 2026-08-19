"""
Data Processing and Analysis Utilities
"""

import numpy as np
from typing import Dict, List

class DataProcessor:
    def __init__(self):
        pass
    
    def detect_anomaly(self, current: Dict, historical_avg: Dict) -> Dict:
        """
        Detect weather anomalies by comparing current conditions to historical averages
        
        Args:
            current: Current weather conditions
            historical_avg: Historical average values with std deviations
            
        Returns:
            Anomaly detection results
        """
        anomalies = []
        
        parameters = ['temperature', 'humidity', 'pressure', 'wind_speed']
        
        for param in parameters:
            current_val = current.get(param)
            avg_val = historical_avg.get(f'{param}_avg')
            std_val = historical_avg.get(f'{param}_std', 5)
            
            if current_val is None or avg_val is None:
                continue
                
            # Calculate z-score
            z_score = abs(current_val - avg_val) / max(std_val, 0.1)
            
            if z_score > 2:
                direction = 'above' if current_val > avg_val else 'below'
                severity = 'high' if z_score > 3 else 'medium'
                anomalies.append({
                    'parameter': param,
                    'current_value': current_val,
                    'average_value': avg_val,
                    'z_score': round(z_score, 2),
                    'direction': direction,
                    'severity': severity,
                    'description': f'{param.replace("_", " ").title()} is significantly {direction} normal'
                })
        
        return {
            'is_anomalous': len(anomalies) > 0,
            'anomaly_count': len(anomalies),
            'anomalies': anomalies,
            'overall_score': round(sum(a['z_score'] for a in anomalies) / max(len(anomalies), 1), 2)
        }
    
    def analyze_trends(self, weather_data: List[Dict]) -> Dict:
        """
        Analyze weather trends from historical data
        
        Args:
            weather_data: List of weather data points with timestamps
            
        Returns:
            Trend analysis results
        """
        if len(weather_data) < 7:
            return {'error': 'Insufficient data for trend analysis'}
        
        # Extract time series for each parameter
        temps = [d.get('temperature', 0) for d in weather_data]
        humidities = [d.get('humidity', 0) for d in weather_data]
        pressures = [d.get('pressure', 0) for d in weather_data]
        
        trends = {}
        
        # Temperature trend
        temp_trend = self._calculate_trend(temps)
        trends['temperature'] = {
            **temp_trend,
            'average': round(np.mean(temps), 1),
            'max': round(max(temps), 1),
            'min': round(min(temps), 1)
        }
        
        # Humidity trend
        humidity_trend = self._calculate_trend(humidities)
        trends['humidity'] = {
            **humidity_trend,
            'average': round(np.mean(humidities), 1)
        }
        
        # Pressure trend
        pressure_trend = self._calculate_trend(pressures)
        trends['pressure'] = {
            **pressure_trend,
            'average': round(np.mean(pressures), 1)
        }
        
        # Generate insights
        insights = self._generate_insights(trends)
        
        return {
            'period_days': len(weather_data),
            'trends': trends,
            'insights': insights
        }
    
    def _calculate_trend(self, values: List[float]) -> Dict:
        """Calculate trend direction and strength"""
        x = np.arange(len(values))
        slope, _ = np.polyfit(x, values, 1)
        
        # Normalize slope for trend strength
        value_range = max(values) - min(values) if max(values) != min(values) else 1
        normalized_slope = slope / value_range * len(values)
        
        if normalized_slope > 0.1:
            direction = 'increasing'
        elif normalized_slope < -0.1:
            direction = 'decreasing'
        else:
            direction = 'stable'
        
        return {
            'direction': direction,
            'slope': round(slope, 3),
            'strength': 'strong' if abs(normalized_slope) > 0.3 else 'moderate' if abs(normalized_slope) > 0.15 else 'weak'
        }
    
    def _generate_insights(self, trends: Dict) -> List[str]:
        """Generate human-readable insights from trend analysis"""
        insights = []
        
        temp_trend = trends.get('temperature', {})
        if temp_trend.get('direction') == 'increasing':
            insights.append(f"Temperature showing {temp_trend.get('strength', '')} warming trend")
        elif temp_trend.get('direction') == 'decreasing':
            insights.append(f"Temperature showing {temp_trend.get('strength', '')} cooling trend")
        
        pressure_trend = trends.get('pressure', {})
        if pressure_trend.get('direction') == 'decreasing' and pressure_trend.get('strength') in ['strong', 'moderate']:
            insights.append("Falling pressure may indicate incoming weather system")
        elif pressure_trend.get('direction') == 'increasing':
            insights.append("Rising pressure suggests stable weather ahead")
        
        humidity_trend = trends.get('humidity', {})
        if humidity_trend.get('direction') == 'increasing' and humidity_trend.get('average', 0) > 70:
            insights.append("Increasing humidity with elevated levels - precipitation possible")
        
        if not insights:
            insights.append("Weather conditions remain stable with no significant trends")
        
        return insights
