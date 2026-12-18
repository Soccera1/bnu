// Use the libc of the running Bun binary, even when both loaders are installed.
export function hostTarget() {
  const { platform, arch } = process;
  if (platform === "darwin") return `darwin-${arch}`;
  if (platform === "linux") {
    const glibc = process.report.getReport().header.glibcVersionRuntime;
    return `linux-${arch}-${glibc ? "gnu" : "musl"}`;
  }
  throw new Error(`No BNU libc bindings for ${platform}-${arch}`);
}
