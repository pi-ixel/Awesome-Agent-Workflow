export async function withDeadline<T>(
  work: Promise<T>,
  milliseconds: number,
  reason: string | Error,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(typeof reason === "string" ? new Error(reason) : reason),
          milliseconds,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
