-- A TV channel's serial has a show type of its own (src/catalog/tv-serials.js), worked out when
-- the series is fetched: the Tamil series stored before are marked to be fetched again.
UPDATE "titles" SET "extras_synced_at" = NULL WHERE "media_type" = 'tv' AND "tmdb_language" = 'ta';
