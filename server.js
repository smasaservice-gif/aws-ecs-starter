const http = require('http');

const PORT = process.env.PORT || 3000;

const requestListener = (req, res) => {
  res.writeHead(200, {'Content-Type': 'application/json'});
  res.end(JSON.stringify({
    ok: true,
    message: 'Hello from ECS Fargate via ALB 🚀',
    path: req.url,
    node: process.version,
    env: {
      NODE_ENV: process.env.NODE_ENV || null
    }
  }));
};

const server = http.createServer(requestListener);
server.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
});
