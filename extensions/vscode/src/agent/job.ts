// What the parts of one task of the agent share.
import type { ProjectPart } from "../core/check";
import type { Container } from "../core/container";
import { Part } from "../core/modelParts";
import type { ModelTier, ServerInfo } from "../core/models";
import { Permissions } from "../core/permissions";
import { DevFactoryApi } from "../core/serverClient";
import { Task } from "../host";

/** What the parts of one task share. */
export interface Job {
  client: DevFactoryApi;
  info: ServerInfo;
  root: string;
  project: string;
  guide: string | undefined;
  /** The command that checks the project. */
  check: string | undefined;
  /** The projects that it checks. */
  parts: ProjectPart[];
  /** Where the commands run. Undefined: in this computer. */
  container: Container | undefined;
  /** What the model has to know about where it works. */
  environment: string;
  permissions: Permissions;
  task: Task;
  /** The model for a part of the work. Undefined: the one the developer chose. */
  model(part: Part): ModelTier | undefined;
  /** Shows what is being done. */
  did(what: string): void;
  spent(tokens: number): void;
  /** Tokens of the whole task, with those of its helpers. */
  used(): number;
}
