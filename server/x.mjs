// Requested coverage. Only dedicated, directory-confirmed feeds can be collected.
function city(slug, name, regionId, lat, lon, aliases = []) {
  return { id: 'x-' + slug, name, country: regionId.slice(0, 2), regionId, kind: 'city', lat, lon, aliases }
}

const countries = [
  { id: 'x-ca', name: 'Canada', country: 'CA', geo: 'CA', kind: 'country', lat: 58, lon: -99, aliases: [] },
  { id: 'x-us', name: 'United States', country: 'US', geo: 'US', kind: 'country', lat: 38.5, lon: -98, aliases: ['United States of America', 'USA', 'US'] },
]

export const X_CITIES = [
  city('vancouver', 'Vancouver', 'CA-BC', 49.28, -123.12),
  city('calgary', 'Calgary', 'CA-AB', 51.04, -114.07),
  city('edmonton', 'Edmonton', 'CA-AB', 53.55, -113.49),
  city('winnipeg', 'Winnipeg', 'CA-MB', 49.90, -97.14),
  city('toronto', 'Toronto', 'CA-ON', 43.65, -79.38),
  city('ottawa', 'Ottawa', 'CA-ON', 45.42, -75.70),
  city('montreal', 'Montréal', 'CA-QC', 45.50, -73.57),
  city('quebec-city', 'Québec City', 'CA-QC', 46.81, -71.21, ['Québec', 'Ville de Québec']),
  city('seattle', 'Seattle', 'US-WA', 47.61, -122.33),
  city('san-francisco', 'San Francisco', 'US-CA', 37.77, -122.42),
  city('los-angeles', 'Los Angeles', 'US-CA', 34.05, -118.24),
  city('denver', 'Denver', 'US-CO', 39.74, -104.99),
  city('dallas-fort-worth', 'Dallas–Fort Worth', 'US-TX', 32.82, -97.04, ['Dallas-Ft. Worth', 'DFW']),
  city('minneapolis', 'Minneapolis', 'US-MN', 44.98, -93.27),
  city('chicago', 'Chicago', 'US-IL', 41.88, -87.63),
  city('detroit', 'Detroit', 'US-MI', 42.33, -83.05),
  city('atlanta', 'Atlanta', 'US-GA', 33.75, -84.39),
  city('miami', 'Miami', 'US-FL', 25.76, -80.19),
  city('washington-dc', 'Washington, D.C.', 'US-DC', 38.91, -77.04, ['Washington']),
  city('boston', 'Boston', 'US-MA', 42.36, -71.06),
  city('new-york-city', 'New York City', 'US-NY', 40.71, -74.01, ['New York']),
]

const halifax = city('halifax', 'Halifax', 'CA-NS', 44.65, -63.58)
export const X_LOCATIONS = [...countries, ...X_CITIES]
const locationCacheMs = 24 * 60 * 60 * 1000

function normalizedPlace(value) {
  return String(value).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

function resolveLocations(places) {
  const resolved = []
  for (const candidate of [...X_LOCATIONS, halifax]) {
    const names = [candidate.name, ...candidate.aliases].map(normalizedPlace)
    const found = places.filter(place =>
      place?.place_type === (candidate.kind === 'country' ? 'country' : 'town')
      && place.country_code === candidate.country
      && names.includes(normalizedPlace(place.name))
      && Number.isSafeInteger(place.woeid) && place.woeid > 0
    )
    if (found.length === 1) {
      resolved.push({ ...candidate, woeid: found[0].woeid, feedName: found[0].name })
    }
  }
  return resolved
}

function serviceError(message, status = 503) {
  return Object.assign(new Error(message), { status, statusCode: status })
}

function rateLimitError(until) {
  return Object.assign(serviceError('X rate limit reached. Try again after the reset.', 429), {
    upstreamStatus: 429, retryAfterMs: Math.max(0, until - Date.now()),
  })
}

function rows(payload, allowEmptySearch = false) {
  if (Array.isArray(payload?.data)) return payload.data
  if (allowEmptySearch && payload?.meta?.result_count === 0 && !payload.errors?.length) return []
  throw serviceError('X returned an incomplete feed.', 502)
}

export function createXClient({ token = '', enabled = false, fetchImpl = globalThis.fetch } = {}) {
  // No environment read on import, no requests at construction, no implicit enable via token.
  let verified = []
  let verifiedAt = 0
  let pendingLocations
  const postSearches = new Map()
  const cooldowns = new Map()

  function checkAccess() {
    if (enabled !== true) throw serviceError('Paid X collection is off.')
    if (typeof token !== 'string' || !token.trim()) throw serviceError('A server-side X bearer token is required.')
  }

  async function get(endpoint, group, parameters) {
    checkAccess()
    const cooldown = cooldowns.get(group) ?? 0
    if (cooldown > Date.now()) throw rateLimitError(cooldown)
    const url = new URL(endpoint, 'https://api.x.com')
    if (parameters) url.search = new URLSearchParams(parameters).toString()
    let response
    try {
      response = await fetchImpl(url, {
        headers: { Authorization: 'Bearer ' + token.trim(), Accept: 'application/json' },
        signal: AbortSignal.timeout(15000),
        redirect: 'error',
      })
    } catch {
      throw serviceError('The X API could not be reached.')
    }
    if (response.status === 429) {
      const now = Date.now()
      const reset = Number(response.headers.get('x-rate-limit-reset')) * 1000
      const retryHeader = response.headers.get('retry-after')
      const retry = /^\d+$/.test(retryHeader ?? '')
        ? now + Number(retryHeader) * 1000 : Date.parse(retryHeader)
      const until = Math.max(reset > now ? reset : 0, retry > now ? retry : 0) || now + 60000
      cooldowns.set(group, until)
      throw rateLimitError(until)
    }
    if (!response.ok) {
      const messages = {
        401: 'X rejected the server bearer token.',
        402: 'X reports insufficient credits.',
        403: 'This X account lacks access to the requested endpoint.',
      }
      throw Object.assign(serviceError(messages[response.status] ?? ('X returned HTTP ' + response.status + '.'), 502), {
        upstreamStatus: response.status,
      })
    }
    try {
      return await response.json()
    } catch {
      throw serviceError('X returned an unreadable response.', 502)
    }
  }

  async function fetchLocations() {
    checkAccess()
    if (verifiedAt && Date.now() - verifiedAt < locationCacheMs) return verified
    if (!pendingLocations) {
      pendingLocations = get('/2/trends/locations', 'locations').then(payload => {
        verified = resolveLocations(rows(payload))
        verifiedAt = Date.now()
        return verified
      }).finally(() => { pendingLocations = undefined })
    }
    return pendingLocations
  }

  async function fetchTrends(location) {
    checkAccess()
    const confirmed = verified.find(item => item.id === location?.id && item.woeid === location?.woeid)
    if (!confirmed) throw serviceError('This place has no verified X trend feed.', 400)
    const payload = await get('/2/trends/by/woeid/' + confirmed.woeid, 'trends', {
      max_trends: '50', 'trend.fields': 'trend_name,tweet_count',
    })
    const resultLocation = payload?.meta?.location
    if (resultLocation && (
      (resultLocation.woeid != null && Number(resultLocation.woeid) !== confirmed.woeid)
      || (resultLocation.country_code && resultLocation.country_code !== confirmed.country)
      || (resultLocation.place_type && resultLocation.place_type !== (confirmed.kind === 'country' ? 'country' : 'town'))
    )) throw serviceError('X returned a different location than the requested feed.', 502)
    return rows(payload).filter(item => typeof item?.trend_name === 'string' && item.trend_name.trim()).map(item => ({
      title: item.trend_name.trim(),
      ...(Number.isFinite(item.tweet_count) ? { tweetCount: item.tweet_count } : {}),
    }))
  }

  async function searchPosts(title) {
    // Quoting the text treats multiword trend names as one phrase in X search syntax.
    const literal = title.replace(/["\\\p{Cc}]/gu, ' ').replace(/\s+/g, ' ').trim()
    if (!literal) throw serviceError('No searchable X topic was supplied.', 400)
    const term = /^#[\p{L}\p{N}_]+$/u.test(literal) ? literal : '"' + literal + '"'
    const payload = await get('/2/tweets/search/recent', 'posts', {
      query: term + ' (place_country:CA OR place_country:US) -is:retweet',
      max_results: '10', 'post.fields': 'created_at',
      expansions: 'author_id', 'user.fields': 'name,username',
    })
    const users = new Map((payload?.includes?.users ?? []).map(user => [user.id, user]))
    return rows(payload, true).slice(0, 10)
      .filter(post => /^\d+$/.test(post?.id) && typeof post.text === 'string')
      .map(post => {
        const user = users.get(post.author_id)
        return {
          id: post.id, text: post.text, url: 'https://x.com/i/web/status/' + post.id,
          author: user?.name ?? null, username: user?.username ?? null, createdAt: post.created_at ?? null,
        }
      })
  }

  async function fetchPosts(topicTitle) {
    checkAccess()
    const title = String(topicTitle ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ')
    if (!title || title.length > 512) throw serviceError('Invalid X topic title.', 400)
    const key = title.toLowerCase()
    if (!postSearches.has(key)) {
      // Keep successful empty results too. Concurrent clicks share one paid read.
      postSearches.set(key, searchPosts(title).catch(error => {
        postSearches.delete(key)
        throw error
      }))
    }
    return postSearches.get(key)
  }

  return { fetchLocations, fetchTrends, fetchPosts }
}
