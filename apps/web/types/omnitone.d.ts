declare module "omnitone" {
  interface FOARenderer {
    input: AudioNode;
    output: AudioNode;
    initialize(): Promise<void>;
    setRotationMatrix4(matrix: ArrayLike<number>): void;
  }
  const Omnitone: {
    createFOARenderer(context: BaseAudioContext, config?: { channelMap?: number[] }): FOARenderer;
  };
  export default Omnitone;
}
