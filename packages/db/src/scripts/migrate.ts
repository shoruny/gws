import 'reflect-metadata'
import { initORM } from '../orm'

type Command = 'up' | 'status'

const COMMANDS: readonly Command[] = ['up', 'status']

function parseCommand(): Command {
  const raw = (process.argv[2] ?? 'up').trim()
  if (!COMMANDS.includes(raw as Command)) {
    throw new Error(`未知命令 "${raw}"，可用命令：up | status`)
  }
  return raw as Command
}

async function main(): Promise<void> {
  const command = parseCommand()
  const orm = await initORM()

  if (!orm) {
    throw new Error('数据库连接失败，迁移未执行')
  }

  try {
    const migrator = orm.getMigrator()

    if (command === 'status') {
      const pending = await migrator.getPendingMigrations()
      const executed = await migrator.getExecutedMigrations()

      console.log(`已执行 ${executed.length} 个迁移，待执行 ${pending.length} 个`)
      for (const migration of executed) {
        console.log(`  executed: ${migration.name}`)
      }
      for (const migration of pending) {
        console.log(`  pending: ${migration.name}`)
      }
      return
    }

    const pending = await migrator.getPendingMigrations()
    console.log(`待执行 ${pending.length} 个迁移`)
    for (const migration of pending) {
      console.log(`  pending: ${migration.name}`)
    }

    const applied = await migrator.up()
    console.log(`本次执行 ${applied.length} 个迁移`)
    for (const migration of applied) {
      console.log(`  applied: ${migration.name}`)
    }
  } finally {
    await orm.close(true)
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`迁移失败：${message}`)
  process.exitCode = 1
})
