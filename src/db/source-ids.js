// Values of title_source_rankings.source, shared by the TMDB sync (writer)
// and the catalog engine (reader)

// TMDB's weekly trending lists (/trending/{movie|tv}/week)
export const TRENDING_SOURCES = {
  movie: 'tmdb_trending_movie_week',
  tv: 'tmdb_trending_tv_week',
}
