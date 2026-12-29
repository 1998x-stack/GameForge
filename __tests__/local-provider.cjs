// Used only in the temporary studio. Keep the real SDK and its wire format.
// The app still validates the configured endpoint before constructing a client.
// No user-provided key or base URL can be forwarded to the local test server.
const Client = require('openai');
const port = Number(process.env.TEST_PROVIDER_PORT);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid fixture port');
class LocalClient extends Client {
  constructor(options) {
    if (options.baseURL !== 'https://api.deepseek.com' || options.apiKey !== 'fixture-key-only') {
      throw Error('Unexpected credentials or host in test client');
    }
    super({ ...options, baseURL: 'http://127.0.0.1:' + port + '/v1' });
  }
}
module.exports = LocalClient;
