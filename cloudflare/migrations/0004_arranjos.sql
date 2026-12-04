CREATE TABLE categories_expanded (
  id INTEGER PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  main_category TEXT NOT NULL DEFAULT 'Plantas'
    CHECK(main_category IN ('Plantas','Acessórios','Arranjos'))
);
INSERT INTO categories_expanded(id,name,main_category)
  SELECT id,name,main_category FROM categories;
DROP TABLE categories;
ALTER TABLE categories_expanded RENAME TO categories;
INSERT OR IGNORE INTO categories(name,main_category) VALUES ('Arranjos','Arranjos');
UPDATE categories SET main_category='Arranjos' WHERE name='Arranjos';
