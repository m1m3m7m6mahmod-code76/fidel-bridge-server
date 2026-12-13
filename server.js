
import http from 'node:http';

const server = http.createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');

  if (req.url.startsWith('/check-firebase')) {
    const results = {};

    for (const [name, url] of Object.entries({
      authentication: 'https://identitytoolkit.googleapis.com/',
      firestore: 'https://firestore.googleapis.com/'
    })) {
      try {
        const response = await fetch(url, {
          signal: AbortSignal.timeout(10000)
        });

        results[name] = {
          connected: true,
          status: response.status
        };
      } catch (error) {
        results[name] = {
          connected: false,
          error: error.message
        };
      }
    }

    res.writeHead(200);
    res.end(JSON.stringify(results));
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
  console.log('Fidel diagnostic server running on port ' + PORT);
});
