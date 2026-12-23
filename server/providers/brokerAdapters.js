import { getProviderStatuses } from './baseProvider.js';

/**
 * Tests configured broker credentials.
 * Angel One runs a real live SmartAPI loginByPassword + TOTP check!
 */
export async function testBrokerConnection(providerId, angelEngine = null) {
  const all = getProviderStatuses();
  const meta = all.find((p) => p.id === providerId);
  if (!meta) {
    return { ok: false, message: `Unknown provider "${providerId}".` };
  }

  if (providerId === 'mock' || providerId === 'delayed' || providerId === 'yahoo') {
    return {
      ok: true,
      provider: providerId,
      message: `${meta.name} is active.`,
      missingEnv: [],
    };
  }

  if (!meta.configured) {
    return {
      ok: false,
      provider: providerId,
      message: `${meta.name} needs credentials before going live. Missing: ${meta.missingEnv.join(', ')}`,
      missingEnv: meta.missingEnv,
      docsUrl: meta.docsUrl,
    };
  }

  if (providerId === 'angelone' && angelEngine) {
    try {
      const loginRes = await angelEngine.login();
      return {
        ok: true,
        provider: providerId,
        message: loginRes.message,
        clientCode: loginRes.clientCode,
        missingEnv: [],
      };
    } catch (err) {
      return {
        ok: false,
        provider: providerId,
        message: err.message || 'Angel One login failed.',
        missingEnv: [],
        docsUrl: meta.docsUrl,
      };
    }
  }

  const endpointHints = {
    kite: 'GET https://api.kite.trade/user/profile',
    upstox: 'GET https://api.upstox.com/v2/user/profile',
    dhan: 'POST https://api.dhan.co/v2/marketfeed/ltp',
  };

  return {
    ok: false,
    provider: providerId,
    message: `Credentials found for ${meta.name}. Wire its live adapter in server/providers/brokerAdapters.js (${endpointHints[providerId] || ''}).`,
    missingEnv: [],
    docsUrl: meta.docsUrl,
  };
}
