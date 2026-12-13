// Make a standalone part number match a discrete token, not a digit inside a GOST or material code.
const normalize=s=>String(s??"").normalize("NFKC").toLocaleLowerCase("ru").replace(/ё/g,"е");
export function matchesCatalogTerm(part,query){
  const words=normalize(query).trim().split(/\s+/).filter(Boolean);
  if(!words.length)return true;
  const text=[part.title,part.name,part.material,part.variant].map(normalize).join(" ");
  const tokens=new Set(text.split(/[^\p{L}\p{N}]+/u));
  return words.every(w=>/^\d+$/.test(w)?tokens.has(w):text.includes(w));
}
export function findCatalogExample(drawings) {
  const matches = drawings.filter(part => part.title === "Вал 1" &&
    part.variant === "00" && part.figure === "1");
  return matches.length === 1 && matches[0].operations > 0 ? matches[0] : null;
}
