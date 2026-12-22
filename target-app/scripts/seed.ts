// Developer-only seeding script. minimist is a devDependency and never ships.
import minimist from "minimist";
const args = minimist(process.argv.slice(2));
console.log(`would seed ${args.count ?? 10} records`);
