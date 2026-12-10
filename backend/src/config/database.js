// config/database.js
// Central Sequelize connection instance. Every model imports this same instance.

import dotenv from "dotenv";
import { Sequelize } from "sequelize";

dotenv.config();

// DB_DIALECT=sqlite is for automated tests only (see tests/). Production stays on MySQL.
const useSqlite = process.env.DB_DIALECT === "sqlite";

const sequelize = useSqlite ? new Sequelize({
  dialect: "sqlite",
  storage: process.env.DB_STORAGE || ":memory:",
  logging: false,
  define: { underscored: true, timestamps: true },
  pool: { max: 1, min: 1, idle: 10000 },
}) : new Sequelize(
  process.env.DB_NAME,
  process.env.DB_USER,
  process.env.DB_PASSWORD,
  {
    host: process.env.DB_HOST,
    port: process.env.DB_PORT || 3306,
    dialect: "mysql",
    logging: process.env.NODE_ENV === "development" ? console.log : false,

    define: {
      underscored: true, // created_at / updated_at instead of createdAt/updatedAt
      timestamps: true,
    },

    pool: {
      max: 10,
      min: 0,
      acquire: 30000,
      idle: 10000,
    },
  }
);

export default sequelize;