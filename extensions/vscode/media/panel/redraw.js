let drawPanel = () => {};

/** Says how the whole panel is drawn (see main.js). It is told here so that no part has to know main.js. */
export function onRedraw(draw) {
  drawPanel = draw;
}

/** Draws the panel again, after something that it shows has changed. */
export function render() {
  drawPanel();
}
