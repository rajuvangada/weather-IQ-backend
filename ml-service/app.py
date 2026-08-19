"""
AI Weather Alerting Agent - ML Prediction Service
Flask microservice for weather predictions using machine learning
"""

from flask import Flask, request, jsonify
from flask_cors import CORS
import numpy as np
from datetime import datetime
import os

from models.temperature_predictor import TemperaturePredictor
from models.severe_weather_classifier import SevereWeatherClassifier
from models.precipitation_predictor import PrecipitationPredictor
from models.wind_predictor import WindPredictor
from utils.data_processor import DataProcessor

app = Flask(__name__)
CORS(app)

# Initialize models
temp_predictor = TemperaturePredictor()
severe_classifier = SevereWeatherClassifier()
precip_predictor = PrecipitationPredictor()
wind_predictor = WindPredictor()
data_processor = DataProcessor()

@app.route('/health', methods=['GET'])
def health_check():
    """Health check endpoint"""
    return jsonify({
        'status': 'ok',
        'service': 'ml-prediction-service',
        'timestamp': datetime.now().isoformat()
    })

@app.route('/predict/temperature', methods=['POST'])
def predict_temperature():
    """
    Predict temperature trend for the next hours
    Input: historical temperature data
    Output: predicted temperatures with confidence scores
    """
    try:
        data = request.json
        historical_temps = data.get('temperatures', [])
        hours_ahead = data.get('hours_ahead', 24)
        
        if len(historical_temps) < 6:
            return jsonify({
                'success': False,
                'error': 'Need at least 6 historical data points'
            }), 400
        
        predictions = temp_predictor.predict(historical_temps, hours_ahead)
        
        return jsonify({
            'success': True,
            'data': {
                'predictions': predictions,
                'model_version': '1.0.0'
            }
        })
    except Exception as e:
        return jsonify({
            'success': False,
            'error': str(e)
        }), 500

@app.route('/predict/severe-weather', methods=['POST'])
def predict_severe_weather():
    """
    Predict likelihood of severe weather events
    Input: current weather conditions
    Output: severe weather probability and type
    """
    try:
        data = request.json
        conditions = {
            'temperature': data.get('temperature'),
            'pressure': data.get('pressure'),
            'humidity': data.get('humidity'),
            'wind_speed': data.get('windSpeed'),
            'pressure_change': data.get('pressureChange', 0),
            'temp_change': data.get('tempChange', 0),
        }
        
        prediction = severe_classifier.predict(conditions)
        
        return jsonify({
            'success': True,
            'data': prediction
        })
    except Exception as e:
        return jsonify({
            'success': False,
            'error': str(e)
        }), 500

@app.route('/predict/anomaly', methods=['POST'])
def detect_anomaly():
    """
    Detect weather anomalies
    Input: current conditions and historical averages
    Output: anomaly score and type
    """
    try:
        data = request.json
        current = data.get('current', {})
        historical_avg = data.get('historical_avg', {})
        
        anomaly = data_processor.detect_anomaly(current, historical_avg)
        
        return jsonify({
            'success': True,
            'data': anomaly
        })
    except Exception as e:
        return jsonify({
            'success': False,
            'error': str(e)
        }), 500

@app.route('/analyze/trends', methods=['POST'])
def analyze_trends():
    """
    Analyze weather trends from historical data
    Input: historical weather data
    Output: trend analysis and insights
    """
    try:
        data = request.json
        weather_data = data.get('data', [])
        
        if len(weather_data) < 7:
            return jsonify({
                'success': False,
                'error': 'Need at least 7 days of data for trend analysis'
            }), 400
        
        trends = data_processor.analyze_trends(weather_data)
        
        return jsonify({
            'success': True,
            'data': trends
        })
    except Exception as e:
        return jsonify({
            'success': False,
            'error': str(e)
        }), 500

@app.route('/predict/precipitation', methods=['POST'])
def predict_precipitation():
    """Predict precipitation probability and intensity"""
    try:
        data = request.json
        prediction = precip_predictor.predict(data)
        return jsonify({'success': True, 'data': prediction})
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)}), 500

@app.route('/predict/wind', methods=['POST'])
def predict_wind():
    """Predict wind changes"""
    try:
        data = request.json
        history = data.get('history', [])
        prediction = wind_predictor.predict(history)
        return jsonify({'success': True, 'data': prediction})
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)}), 500

@app.route('/admin/retrain', methods=['POST'])
def retrain_models():
    """Trigger retraining for all models"""
    try:
        # In a real app, you'd pass data here
        temp_predictor.retrain([])
        severe_classifier.retrain([])
        precip_predictor.retrain([])
        wind_predictor.retrain([])
        
        return jsonify({
            'success': True,
            'message': 'All models retrained successfully',
            'timestamp': datetime.now().isoformat()
        })
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)}), 500

@app.route('/admin/metrics', methods=['GET'])
def get_metrics():
    """Get performance metrics for all models"""
    try:
        metrics = {
            'temperature': temp_predictor.get_metrics(),
            'severe_weather': severe_classifier.get_metrics(),
            'precipitation': precip_predictor.get_metrics(),
            'wind': wind_predictor.get_metrics()
        }
        return jsonify({'success': True, 'data': metrics})
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)}), 500

if __name__ == '__main__':
    port = int(os.environ.get('ML_SERVICE_PORT', 5001))
    debug = os.environ.get('FLASK_DEBUG', 'false').lower() == 'true'
    app.run(host='0.0.0.0', port=port, debug=debug)
