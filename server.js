
import http from 'node:http';

const server = http.createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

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
          : 'Firestore responded but access needs checking'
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

server.listen(PORT, '0.0.0.0', () => {
  console.log('Fidel Firestore test server running');
});
