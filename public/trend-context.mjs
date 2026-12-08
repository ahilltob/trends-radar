export function trendContext({mode, source, topic, place, country, asOf, latestFeeds, rank}) {
  const context = {
    mode, source, topicId:topic?.id || null, topicTitle:topic?.title || null,
    placeId:place?.id || null, placeName:place?.name || null, country:place?.country || country || null,
    asOf:new Date(asOf).toISOString()
  };
  if (source !== 'x' || !topic) return context;
  if (mode === 'live') {
    const feed = latestFeeds?.find(item => item.source === 'x' && item.locationId === place?.feeds?.x?.id);
    const row = feed?.rows.find(item => item.topicId === topic.id);
    if (row) {
      context.observedAt = feed.time;
      context.topicTitle = row.title;
    }
  } else if (place?.source === 'x' && rank?.rank != null && rank.time) {
    context.observedAt = rank.time;
  }
  return context;
}

export function xPostsPath(context) {
  const query = new URLSearchParams({topic:context.topicId});
  const place = context.placeId || context.country;
  if (place) query.set('placeId',place);
  if (context.observedAt) query.set('observedAt',context.observedAt);
  if (context.mode === 'replay') query.set('asOf',context.asOf);
  return '/api/x/posts?' + query;
}
