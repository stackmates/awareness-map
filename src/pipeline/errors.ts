/** A refusal: bad input or a guard. The CLI exits 1 with this one-line reason. Anything else thrown is an internal fault (exit 2). */
export class Refusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Refusal";
  }
}
