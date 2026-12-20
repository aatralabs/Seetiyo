-- Times without a zone are UTC (src/db/index.js), and the database's own clock (now(),
-- defaultNow) must agree. A Node server asks for UTC on each connection; a Worker connects
-- through Hyperdrive, which may not pass that on. So Seetiyo's own database user gets UTC as
-- its default, on every connection however made. Any user may set its own defaults; where that
-- is refused, the server's own setting still holds.
DO $utc$
BEGIN
  EXECUTE 'ALTER ROLE CURRENT_USER SET TimeZone = ''UTC''';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Time zone default not set (%). Connections still ask for UTC themselves.', SQLERRM;
END
$utc$;
