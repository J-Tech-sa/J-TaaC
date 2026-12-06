import {
  createRegistry,
  createRuntime,
  InMemoryUndoLedger,
  PiiSessionVault,
  type ToolRegistry,
  type Runtime,
} from '../../shared/deps.ts';
import type { PocPorts } from './ports.ts';
import { createInMemoryPocPorts } from './ports.ts';
import {
  customerRegisterTool,
  customerLookupTool,
  invoiceIssueTool,
  invoiceDiscountTool,
  seatReserveTool,
  bookingSendConfirmationSmsTool,
  taskCreateTool,
  taskBulkMoveTool,
  boardSummaryTool,
} from './tools.ts';

export async function createPocRegistry(): Promise<ToolRegistry> {
  const registry = await createRegistry({
    tools: [
      customerRegisterTool as any,
      customerLookupTool as any,
      invoiceIssueTool as any,
      invoiceDiscountTool as any,
      seatReserveTool as any,
      bookingSendConfirmationSmsTool as any,
      taskCreateTool as any,
      taskBulkMoveTool as any,
      boardSummaryTool as any,
    ],
  });
  return registry;
}

export async function createPocRuntime(
  ports?: PocPorts,
  systemSecret = 'poc-super-secret-key-32-chars-long-12345!'
): Promise<{
  registry: ToolRegistry;
  runtime: Runtime;
  ports: PocPorts;
  undoLedger: InMemoryUndoLedger;
  piiVault: PiiSessionVault;
}> {
  const effectivePorts = ports ?? createInMemoryPocPorts();
  const registry = await createPocRegistry();
  const undoLedger = new InMemoryUndoLedger();
  const piiVault = new PiiSessionVault();

  const runtime = createRuntime({
    registry,
    undoLedger,
    piiVault,
    systemSecret,
  });

  return {
    registry,
    runtime,
    ports: effectivePorts,
    undoLedger,
    piiVault,
  };
}
