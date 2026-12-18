const HTML_ENTITIES={
  '&':'&amp;',
  '<':'&lt;',
  '>':'&gt;',
  '"':'&quot;',
  "'":'&#39;'
};

export function firstNameToken(value){
  if(typeof value!=='string')return '';
  return value.trim().split(/\s+/u,1)[0]||'';
}

export function escapeHtml(value){
  return String(value).replace(/[&<>"']/g,character=>HTML_ENTITIES[character]);
}

export function occupiedNameLabel(value,fallback){
  const firstName=firstNameToken(value);
  return firstName?escapeHtml(firstName):fallback;
}
