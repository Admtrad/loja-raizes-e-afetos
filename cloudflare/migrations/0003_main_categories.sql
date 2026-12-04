ALTER TABLE categories ADD COLUMN main_category TEXT NOT NULL DEFAULT 'Plantas'
  CHECK(main_category IN ('Plantas','Acessórios'));
UPDATE categories SET main_category='Acessórios'
WHERE lower(name) LIKE '%vaso%' OR lower(name) LIKE '%acess%' OR lower(name) LIKE '%substrato%' OR lower(name) LIKE '%adubo%' OR lower(name) LIKE '%ferrament%';
INSERT OR IGNORE INTO categories(name,main_category) VALUES ('Plantas','Plantas'),('Acessórios','Acessórios');
