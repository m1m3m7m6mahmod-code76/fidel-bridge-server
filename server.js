
import http from 'node:http';

const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');

  console.log('REQUEST:', req.method, req.url);

  res.writeHead(200);

  res.end(JSON.stringify({
    status: 'ok',
    service: 'fidel-api',
    path: req.url,
    message: 'FIDEL SERVER VERSION 2 IS WORKING'
  }));
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, '0.0.0.0', () => {
  console.log('FIDEL SERVER VERSION 2 STARTED ON PORT ' + PORT);
});
