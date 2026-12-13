export const characters = [
  { id: 'spike', name: 'Шип', species: 'Угольная жаба', description: 'Освещает путь янтарными усиками.', portrait: 0 },
  { id: 'luma', name: 'Лума', species: 'Гребенчатая жаба', description: 'Во время дождя её спинной гребень светится зелёным.', portrait: 1 },
  { id: 'spark', name: 'Искра', species: 'Веерная жаба', description: 'Собирает светящиеся камни у тёплых ключей.', portrait: 2 },
  { id: 'pix', name: 'Пикс', species: 'Жаба со световыми усиками', description: 'У Пикса четыре световых усика.', portrait: 3 },
  { id: 'ray', name: 'Лучик', species: 'Янтарная жаба', description: 'Предпочитает открытые тёплые камни.', portrait: 4 },
];

export const relations = [
  { parent: 'spike', child: 'spark' },
  { parent: 'luma', child: 'spark' },
  { parent: 'spark', child: 'pix' },
  { parent: 'spark', child: 'ray' },
];
