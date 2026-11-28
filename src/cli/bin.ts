#!/usr/bin/env node
import { defaultContext } from "../pipeline/context.js";
import { main } from "./main.js";

process.exitCode = await main(process.argv.slice(2), defaultContext());
