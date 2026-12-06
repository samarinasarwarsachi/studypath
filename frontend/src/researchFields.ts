// PATH: StudyPath/frontend/src/researchFields.ts  (new file)
import type { FieldGroup } from './Dropdown';

/* Research fields for "Add a paper". Covers every kind of study, not only computer science.
   The names that were already in the database (AI/ML, Cyber Security, ...) are kept exactly as they were, so nothing is duplicated.
   A field typed by the user that is not in this list is still saved, and shows up under "Other" next time. */
export const FIELD_GROUPS: FieldGroup[] = [
  { group: 'Computer Science & IT', items: [
    'AI/ML', 'Algorithms & Theory', 'Bioinformatics', 'Computer Networks', 'Computer Vision', 'Cyber Security', 'Data Science', 'Databases',
    'Distributed & Cloud Computing', 'Embedded Systems & IoT', 'Human-Computer Interaction', 'Natural Language Processing', 'Operating Systems',
    'Programming Languages', 'Robotics', 'Software Engineering', 'Computer Graphics',
  ] },
  { group: 'Engineering & Technology', items: [
    'Electrical Engineering', 'Electronics & Communication', 'Mechanical Engineering', 'Civil Engineering', 'Chemical Engineering',
    'Aerospace Engineering', 'Biomedical Engineering', 'Materials Science', 'Energy & Renewables', 'Environmental Engineering',
  ] },
  { group: 'Natural Sciences', items: [
    'Physics', 'Chemistry', 'Biology', 'Biotechnology', 'Genetics', 'Neuroscience', 'Earth & Geoscience', 'Astronomy & Space', 'Climate Science', 'Agriculture',
  ] },
  { group: 'Mathematics & Statistics', items: ['Mathematics', 'Statistics', 'Applied Mathematics', 'Operations Research'] },
  { group: 'Health & Medicine', items: ['Medicine', 'Public Health', 'Pharmacy', 'Nursing', 'Dentistry', 'Nutrition', 'Psychology'] },
  { group: 'Social Sciences', items: ['Economics', 'Sociology', 'Political Science', 'Law', 'Education', 'Anthropology', 'Geography', 'International Relations', 'Journalism & Media'] },
  { group: 'Business & Management', items: ['Business & Management', 'Finance', 'Accounting', 'Marketing', 'Entrepreneurship', 'Supply Chain'] },
  { group: 'Arts & Humanities', items: ['History', 'Philosophy', 'Linguistics', 'Literature', 'Religious Studies', 'Architecture', 'Design', 'Arts & Culture'] },
  { group: 'Other', items: ['General', 'Interdisciplinary'] },
];

/** The built-in list (A to Z inside each group) plus any extra field names that already exist on the server. */
export function mergeFieldGroups(serverNames: string[]): FieldGroup[] {
  const known = new Set(FIELD_GROUPS.flatMap(g => g.items.map(x => x.toLowerCase())));
  const extra: string[] = [];
  for (const raw of serverNames) {
    const name = raw.trim();
    if (name && !known.has(name.toLowerCase())) { known.add(name.toLowerCase()); extra.push(name); }
  }
  extra.sort((a, b) => a.localeCompare(b));
  return FIELD_GROUPS.map(g => ({ group: g.group, items: [...g.items, ...(g.group === 'Other' ? extra : [])].sort((a, b) => a.localeCompare(b)) }));
}