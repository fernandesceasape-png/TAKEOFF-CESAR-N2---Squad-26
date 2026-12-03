// P10: plano dividido de carga entre contêineres. Função pura: sem relógio, acaso ou estado.
//
// Toda a conta é feita em milésimos de tonelada (inteiros), para a soma fechar sem erro de ponto
// flutuante. A folga é arredondada para BAIXO em 3 casas: nunca se aloca mais do que o contêiner tem.
// O plano fecha com tolerância de 0,001 t (um milésimo).
const MILLI = 1000;
const TOLERANCE_MILLI = 1;

const toTon = milli => milli / MILLI;
const isPositive = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byDistanceThenId = (a, b) => compare(a.distance, b.distance) || compare(a.resource, b.resource);

// weight: toneladas da carga. candidates: [{ resource, free, distance }], free em toneladas.
// Devolve um destes formatos:
//   { kind: 'single', options: [{ resource, quantityTon, freeTon, distance }] }  cabe inteira em um contêiner
//   { kind: 'split', allocations: [{ resource, quantityTon }], totalTon }         precisa dividir
//   { kind: 'insufficient', missingTon, totalFreeTon }                            nem a soma das folgas basta
//   { kind: 'invalid', reason }                                                   entrada inválida
function planSplit(weight, candidates) {
  if (!isPositive(weight) || !Array.isArray(candidates)) return { kind: 'invalid', reason: 'Peso inválido ou lista de contêineres ausente.' };
  const weightMilli = Math.round(weight * MILLI);
  if (weightMilli < 1) return { kind: 'invalid', reason: 'Peso abaixo de 0,001 t.' };

  // Ignora folga inválida ou menor que 0,001 t, e contêiner repetido (vale a primeira ocorrência).
  const seen = new Set();
  const usable = [];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate.resource !== 'string' || seen.has(candidate.resource)) continue;
    const freeMilli = isPositive(candidate.free) ? Math.floor(candidate.free * MILLI + 1e-9) : 0;
    if (freeMilli < 1) continue;
    seen.add(candidate.resource);
    usable.push({ resource: candidate.resource, freeMilli, distance: Number.isFinite(candidate.distance) ? candidate.distance : Infinity });
  }

  // Cabe inteira em um contêiner: sem divisão, do mais próximo ao mais distante.
  const fitting = usable.filter(c => c.freeMilli >= weightMilli).sort(byDistanceThenId);
  if (fitting.length > 0) {
    return {
      kind: 'single',
      options: fitting.map(c => ({ resource: c.resource, quantityTon: toTon(weightMilli), freeTon: toTon(c.freeMilli), distance: c.distance })),
    };
  }

  // Divide: maior folga primeiro (menos contêineres), depois distância e ID.
  const ordered = [...usable].sort((a, b) => b.freeMilli - a.freeMilli || byDistanceThenId(a, b));
  const allocations = [];
  let remaining = weightMilli;
  for (const container of ordered) {
    const quantity = Math.min(container.freeMilli, remaining);
    allocations.push({ resource: container.resource, quantityMilli: quantity, freeMilli: container.freeMilli, distance: container.distance });
    remaining -= quantity;
    if (remaining <= TOLERANCE_MILLI) break;
  }

  if (remaining > TOLERANCE_MILLI) {
    const totalFreeMilli = usable.reduce((total, c) => total + c.freeMilli, 0);
    return { kind: 'insufficient', missingTon: toTon(remaining), totalFreeTon: toTon(totalFreeMilli) };
  }
  // Um único contêiner dentro da tolerância de 0,001 t é uma alocação simples, não uma divisão.
  if (allocations.length === 1) {
    const [only] = allocations;
    return { kind: 'single', options: [{ resource: only.resource, quantityTon: toTon(only.quantityMilli), freeTon: toTon(only.freeMilli), distance: only.distance }] };
  }
  return {
    kind: 'split',
    allocations: allocations.map(a => ({ resource: a.resource, quantityTon: toTon(a.quantityMilli) })),
    totalTon: toTon(allocations.reduce((total, a) => total + a.quantityMilli, 0)),
  };
}

module.exports = { planSplit };
