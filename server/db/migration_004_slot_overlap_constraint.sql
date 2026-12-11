-- Migration 004: make double-booking impossible at the database level.
--
-- POST /api/booking checks for an overlapping slot and then inserts. Two
-- requests arriving together can both pass the check and both insert. An
-- exclusion constraint closes that race: PostgreSQL itself rejects any row
-- whose [start,end) time range overlaps another active booking in the same
-- lab on the same day (error 23P01, mapped to HTTP 409 in routes/booking.js).
--
-- If this fails with "could not create exclusion constraint", existing data
-- already has overlapping bookings — list them with the query at the bottom.

CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE slots DROP CONSTRAINT IF EXISTS slots_no_overlap;
ALTER TABLE slots ADD CONSTRAINT slots_no_overlap
  EXCLUDE USING gist (
    lab_id WITH =,
    tsrange(date + start_time, date + end_time, '[)') WITH &&
  )
  WHERE (status <> 'cancelled');

-- Find existing overlaps:
-- SELECT a.id, b.id, a.lab_id, a.date, a.start_time, a.end_time, b.start_time, b.end_time
-- FROM slots a JOIN slots b ON a.lab_id = b.lab_id AND a.date = b.date AND a.id < b.id
-- WHERE a.status <> 'cancelled' AND b.status <> 'cancelled'
--   AND a.start_time < b.end_time AND a.end_time > b.start_time;
