
import http from 'node:http';

const server = http.createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');

  if (req.url.startsWith('/check-auth')) {
    const apiKey = process.env.FIREBASE_API_KEY;

    if (!apiKey) {
      res.writeHead(500);
      res.end(JSON.stringify({
        accessible: false,
        error: 'FIREBASE_API_KEY is missing'
      }));
      return;
    }

    try {
      const response = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            returnSecureToken: true
          }),
          signal: AbortSignal.timeout(15000)
        }
      );

      const data = await response.json();

      res.writeHead(200);
      res.end(JSON.stringify({
        service: 'Firebase Authentication',
        httpStatus: response.status,
        accessible: response.status !== 403,
        firebaseMessage: data.error?.message || 'No error message',
        note: 'This test does not sign in or change any account.'
      }));

    } catch (error) {
      res.writeHead(200);
      res.end(JSON.stringify({
        accessible: false,
        error: error.message
      }));
    }

    return;
  }

  if (req.url.startsWith('/check-firestore')) {
    try {
      const url =
        'https://firestore.googleapis.com/v1/projects/fidel-d29e1/databases/(default)/documents/products?pageSize=1';

      const response = await fetch(url, {
        signal: AbortSignal.timeout(15000)
      });

      res.writeHead(200);
      res.end(JSON.stringify({
        service: 'Fidel Firestore',
        httpStatus: response.status,
        accessible: response.ok,
        message: response.ok
          ? 'Firestore read successful'
          : 'Firestore access needs checking'
      }));

    } catch (error) {
      res.writeHead(200);
      res.end(JSON.stringify({
        accessible: false,
        error: error.message
      }));
    }

    return;
  }

  res.writeHead(200);
  res.end(JSON.stringify({
    status: 'ok',
    service: 'fidel-api'
  }));
});

const PORT = process.env.PORT || 3000;

server.on('error', (error) => {
  console.error('Server error:', error);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Fidel API running on port ${PORT}`);
});
