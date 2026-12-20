// TMDB genre ids used for genre discovery, kept explicit per media type.
// Movie and TV genre namespaces differ: TV has no Thriller or Romance
// genre, and combines Action & Adventure and Sci-Fi & Fantasy. Verified against
// /genre/movie/list and /genre/tv/list on 2026-12-05. The names are TMDB's and are
// checked in tests against the catalog genre filters they must satisfy.

const TMDB_GENRES = {
  movie: {
    action: { id: 28, name: 'Action' },
    animation: { id: 16, name: 'Animation' },
    comedy: { id: 35, name: 'Comedy' },
    drama: { id: 18, name: 'Drama' },
    family: { id: 10751, name: 'Family' },
    romance: { id: 10749, name: 'Romance' },
    thriller: { id: 53, name: 'Thriller' },
  },
  tv: {
    action_adventure: { id: 10759, name: 'Action & Adventure' },
    animation: { id: 16, name: 'Animation' },
    comedy: { id: 35, name: 'Comedy' },
    drama: { id: 18, name: 'Drama' },
    family: { id: 10751, name: 'Family' },
    kids: { id: 10762, name: 'Kids' },
  },
}

const { movie: M, tv: T } = TMDB_GENRES

// Tamil genre discovery: which TMDB genres feed which catalogs.
// Genres within a media type are OR-ed (TMDB with_genres "a|b").
// tv: null means TMDB has no matching TV genres for that collection.
export const TAMIL_GENRE_DISCOVERY = {
  action: { catalogs: ['ta_mixed_action'], movie: [M.action, M.thriller], tv: [T.action_adventure] },
  comedy: { catalogs: ['ta_mixed_comedy'], movie: [M.comedy, M.family], tv: [T.comedy, T.family, T.kids] },
  romance: { catalogs: ['ta_mixed_romance'], movie: [M.romance, M.drama], tv: [T.drama] },
  animation: { catalogs: ['ta_mixed_animation'], movie: [M.animation], tv: [T.animation] },
}

// English Animation & Family (en_animation: English-original animation or family movies)
export const ENGLISH_ANIMATION_FAMILY = { catalogs: ['en_animation'], movie: [M.animation, M.family] }

// TMDB with_genres value meaning "any of these genres"
export function anyOfGenres(genres) {
  return genres.map((genre) => genre.id).join('|')
}
