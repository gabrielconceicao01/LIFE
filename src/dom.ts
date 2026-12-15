/** Busca um elemento pelo id e avisa claramente se ele não existir no HTML. */
export const byId = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Elemento #${id} não encontrado no HTML.`);
  }
  return el as T;
};
