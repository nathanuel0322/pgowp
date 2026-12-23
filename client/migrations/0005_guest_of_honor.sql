-- The guest of honor's name, the age they're turning (birthdays only) and their T-shirt size, asked on /book.
-- Runs after 0004, which rebuilds the bookings table and would drop columns it doesn't list.

ALTER TABLE bookings ADD COLUMN honoree_name TEXT NOT NULL DEFAULT '';
ALTER TABLE bookings ADD COLUMN honoree_age TEXT NOT NULL DEFAULT '';
ALTER TABLE bookings ADD COLUMN shirt_size TEXT NOT NULL DEFAULT '';
