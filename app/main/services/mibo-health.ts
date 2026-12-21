/** systemd's standard service startup window is 90 seconds. The post-start
 * probe must allow the guard and worker to finish booting within it. */
const systemdHealthWaitMs = 85_000;

export async function waitForMiBoHealth(probe: () => Promise<unknown>, systemdStartup: boolean): Promise<void> {
  const deadline = systemdStartup ? Date.now() + systemdHealthWaitMs : undefined;
  for (let attempt = 0; ; attempt++) {
    try {
      await probe();
      return;
    } catch (error) {
      if (deadline === undefined ? attempt >= 9 : Date.now() >= deadline) throw error;
      const wait = deadline === undefined ? 500 : Math.min(500, Math.max(0, deadline - Date.now()));
      await new Promise<void>(resolve => setTimeout(resolve, wait));
    }
  }
}
