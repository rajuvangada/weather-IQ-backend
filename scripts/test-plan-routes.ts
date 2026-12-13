import axios from 'axios';

async function main() {
  try {
    const login = await axios.post('http://localhost:5000/api/auth/login', {
      email: 'raj@gmail.com',
      password: 'Rajuu@4466',
    });
    const token = login.data.data.token;
    console.log('Logged in successfully. User:', login.data.data.user.email);

    const planRes = await axios.post(
      'http://localhost:5000/api/routeguard/plan',
      {
        origin: { lat: 16.5062, lon: 80.6480, name: 'Vijayawada' },
        destination: { lat: 17.6868, lon: 83.2185, name: 'Visakhapatnam' },
      },
      {
        headers: { Authorization: `Bearer ${token}` },
      }
    );

    const routes = planRes.data.routes || planRes.data.data?.routes;
    console.log(`Routes returned count: ${routes ? routes.length : 0}`);
    if (routes) {
      routes.forEach((r: any, i: number) => {
        console.log(`Route ${i + 1}: ${r.name} (${r.summary}) - ${r.totalDistanceKm} km, ${r.totalDurationMinutes} mins, Risk: ${r.overallRiskLevel}`);
      });
    } else {
      console.log('planRes.data:', JSON.stringify(planRes.data, null, 2));
    }
  } catch (err: any) {
    console.error('Plan test error:', err.response?.data || err.message);
  }
}

main();
