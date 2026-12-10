-- Dishes the photo library had no photo for, counted, so the next batch of library photos covers what menus sell.
CREATE TABLE dish_library_misses (
  name      text NOT NULL,
  category  text NOT NULL DEFAULT '',
  seen      int NOT NULL DEFAULT 1,
  last_seen timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (name, category)
);
