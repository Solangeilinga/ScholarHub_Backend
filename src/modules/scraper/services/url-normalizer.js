function normalizeLink(link) {
  try {
    const url = new URL(link)
    url.hash = ''

    // Retirer uniquement les paramètres de tracking connus : les paramètres
    // fonctionnels et la casse du chemin peuvent distinguer deux candidatures.
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_.+|fbclid|gclid|mc_cid|mc_eid|ref_src)$/i.test(key)) {
        url.searchParams.delete(key)
      }
    }
    url.searchParams.sort()
    if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/$/, '')
    return url.toString()
  } catch {
    return String(link || '').trim()
  }
}

module.exports = { normalizeLink }
