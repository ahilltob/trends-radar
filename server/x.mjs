// Requested coverage. A live directory entry or successful dedicated feed confirms availability.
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

// Historical Twitter trend-directory WOEIDs are candidates for a live check.
// https://gist.github.com/freakynit/bcfad39373ccfb84bd8e5a304f14b630/011e4fd2e2d919efd6ba9cd895edd1525a6495ea
const historicalWoeids = {
  ca:23424775, us:23424977, vancouver:9807, calgary:8775, edmonton:8676, winnipeg:2972,
  toronto:4118, ottawa:3369, montreal:3534, 'quebec-city':3444, seattle:2490383,
  'san-francisco':2487956, 'los-angeles':2442047, denver:2391279, 'dallas-fort-worth':2388929,
  minneapolis:2452078, chicago:2379574, detroit:2391585, atlanta:2357024, miami:2450022,
  'washington-dc':2514815, boston:2367105, 'new-york-city':2459115,
}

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
  let directoryMethod = null
  let verificationIssue = null
  const prefetched = new Map()
  const observed = new Map()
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
      pendingLocations = loadLocations().then(locations => {
        verified = locations
        verifiedAt = directoryMethod === 'feed-response' ? 0 : Date.now()
        return verified
      }).finally(() => { pendingLocations = undefined })
    }
    return pendingLocations
  }

  async function loadLocations() {
    prefetched.clear()
    verificationIssue = null
    const missing = error => [404,410].includes(error.upstreamStatus)
    try {
      const payload = await get('/2/trends/locations','locations')
      const result = resolveLocations(rows(payload))
      directoryMethod = 'v2-directory'
      return result
    } catch (error) { if (!missing(error)) throw error }
    try {
      const entries = await get('/1.1/trends/available.json','locations')
      if (!Array.isArray(entries)) throw serviceError('X returned an incomplete location directory.',502)
      const result = resolveLocations(entries.map(place => ({...place, country_code:place.countryCode,
        place_type:place.placeType?.name?.toLowerCase()})))
      directoryMethod = 'legacy-directory'
      return result
    } catch (error) {
      if (!missing(error) && error.upstreamStatus !== 403) throw error
    }
    directoryMethod = 'feed-response'
    return verifyHistoricalLocations()
  }

  async function readTrends(confirmed, direct = false) {
    const payload = await get('/2/trends/by/woeid/' + confirmed.woeid, 'trends', { max_trends:'50' })
    const resultLocation = payload?.meta?.location
    if (resultLocation && (
      (resultLocation.woeid != null && Number(resultLocation.woeid) !== confirmed.woeid)
      || (resultLocation.country_code && resultLocation.country_code !== confirmed.country)
      || (resultLocation.place_type && String(resultLocation.place_type).toLowerCase() !== (confirmed.kind === 'country' ? 'country' : 'town'))
      || (resultLocation.name && ![confirmed.name,...confirmed.aliases].map(normalizedPlace).includes(normalizedPlace(resultLocation.name)))
    )) throw Object.assign(serviceError('X returned a different location than the requested feed.',502), {unconfirmed:true})
    if (direct && (!Array.isArray(payload?.data) || (payload.errors && (!Array.isArray(payload.errors) || payload.errors.length)))) {
      throw Object.assign(serviceError('X did not confirm this trend feed.',502),{unconfirmed:true})
    }
    const result = rows(payload).filter(item => typeof item?.trend_name === 'string' && item.trend_name.trim()).map(item => ({
      title: item.trend_name.trim(),
      ...(Number.isFinite(item.tweet_count) ? { tweetCount: item.tweet_count } : {}),
    }))
    if (direct && ((!result.length && Number(resultLocation?.woeid) !== confirmed.woeid)
        || (resultLocation != null && (typeof resultLocation !== 'object' || Array.isArray(resultLocation))))) {
      throw Object.assign(serviceError('X did not confirm this trend feed.',502),{unconfirmed:true})
    }
    observed.set(confirmed.id,new Date().toISOString())
    return result
  }

  async function verifyHistoricalLocations() {
    const confirmed = new Map()
    const deadline = Date.now() + 45_000
    let next = 0, stopped
    async function worker() {
      while (!stopped && next < X_LOCATIONS.length && Date.now() < deadline) {
        const location = X_LOCATIONS[next++]
        const candidate = {...location,woeid:historicalWoeids[location.id.slice(2)],verification:'feed-response'}
        try {
          const result = await readTrends(candidate, true)
          prefetched.set(candidate.id,result)
          confirmed.set(candidate.id,candidate)
        } catch (error) {
          if (!error.unconfirmed && ![400,404,410].includes(error.upstreamStatus)) stopped = error
        }
      }
    }
    await Promise.all([worker(),worker(),worker()])
    if (!confirmed.size) throw stopped || serviceError('X confirmed no dedicated feeds from the requested locations.',502)
    if (confirmed.size !== X_LOCATIONS.length) {
      const skipped = X_LOCATIONS.length - confirmed.size
      verificationIssue = { skipped, error:stopped || serviceError('X did not confirm ' + skipped + ' requested feeds during this poll.',502) }
    }
    return X_LOCATIONS.filter(location => confirmed.has(location.id)).map(location => confirmed.get(location.id))
  }

  async function fetchTrends(location) {
    checkAccess()
    const confirmed = verified.find(item => item.id === location?.id && item.woeid === location?.woeid)
    if (!confirmed) throw serviceError('This place has no verified X trend feed.', 400)
    if (!prefetched.has(location.id)) return readTrends(confirmed)
    const result = prefetched.get(location.id)
    prefetched.delete(location.id)
    return result
  }

  async function searchPosts(title, window) {
    // Quoting the text treats multiword trend names as one phrase in X search syntax.
    const literal = title.replace(/["\\\p{Cc}]/gu, ' ').replace(/\s+/g, ' ').trim()
    if (!literal) throw serviceError('No searchable X topic was supplied.', 400)
    const term = /^#[\p{L}\p{N}_]+$/u.test(literal) ? literal : '"' + literal + '"'
    const payload = await get('/2/tweets/search/recent', 'posts', {
      query: term + ' (place_country:CA OR place_country:US) -is:retweet',
      ...(window && {start_time:window.start, end_time:window.end, sort_order:'relevancy'}),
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

  async function fetchPosts(topicTitle, window) {
    checkAccess()
    const title = String(topicTitle ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ')
    if (!title || title.length > 512) throw serviceError('Invalid X topic title.', 400)
    // Episode requests are shared by the persistent cache across processes.
    if (window) return searchPosts(title, window)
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

  return { fetchLocations, fetchTrends, fetchPosts, directoryMethod:() => directoryMethod, verificationIssue:() => verificationIssue,
    observedAt:location => observed.get(location.id) }
}
