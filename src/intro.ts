// Disco de abertura: aparece, gira 3 voltas e sai rolando para a direita (animação em CSS).
// Aqui só cuidamos de pular com um toque e de remover a tela quando termina.

export const initIntro = (): void => {
  const intro = document.getElementById('intro');
  if (!intro) {
    return;
  }
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    intro.remove();
    return;
  }
  let finished = false;
  const finish = (): void => {
    if (finished) {
      return;
    }
    finished = true;
    intro.classList.add('is-done');
    window.setTimeout(() => intro.remove(), 500);
  };
  intro.addEventListener('click', finish);
  intro.addEventListener('animationend', (ev) => {
    if (ev.target === intro) {
      finish();
    }
  });
  window.setTimeout(finish, 5000); // garantia
};
