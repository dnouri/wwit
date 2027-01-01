// Cloudflare Workers entry. Bindings: ALLOWED_ORIGINS (comma-separated, default *), ACCESS_KEY, ALLOWED_HOSTS.
import { createRelayHandler } from './relay.mjs'

function list(value) {
  const entries = (value || '').split(',').map((entry) => entry.trim()).filter(Boolean)
  return entries.length ? entries : undefined
}

export default {
  fetch(request, env = {}) {
    return createRelayHandler({
      allowedOrigins: list(env.ALLOWED_ORIGINS),
      accessKey: env.ACCESS_KEY || undefined,
      allowedHosts: list(env.ALLOWED_HOSTS),
    })(request)
  },
}
