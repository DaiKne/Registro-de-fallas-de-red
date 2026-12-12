<?php
declare(strict_types=1);

/**
 * Plantilla de configuración local para la API PHP (XAMPP / MySQL).
 *
 * Copia este archivo como `api/config.local.php` y ajusta las credenciales
 * y orígenes CORS permitidos según tu entorno. Nunca subas `config.local.php`
 * al repositorio.
 */
return [
    // Host del servidor MySQL / MariaDB (en XAMPP suele ser 127.0.0.1 o localhost)
    'db_host' => '127.0.0.1',

    // Puerto de MySQL / MariaDB (por defecto 3306)
    'db_port' => 3306,

    // Nombre de la base de datos importada desde database/registros_noc.sql
    'db_name' => 'registros_noc',

    // Usuario de base de datos (por defecto 'root' en XAMPP)
    'db_user' => 'root',

    // Contraseña del usuario de base de datos (vacía por defecto en XAMPP)
    'db_pass' => '',

    // Juego de caracteres de la conexión PDO
    'db_charset' => 'utf8mb4',

    // Zona horaria utilizada por la API para fechas y horas por defecto
    'timezone' => 'America/Caracas',

    // Orígenes permitidos para CORS (usa ['*'] en desarrollo o dominios específicos en producción)
    'cors_allowed_origins' => ['*'],

    // Configuración de SaePlus (solo lectura para sección NOC; definir localmente sin subir al repositorio)
    'sae_base_url' => 'https://fibextelecom.saeplus.com',
    'sae_empresa' => 'wave',
    'sae_user' => '',
    'sae_password' => '',

    // Configuración de AdminOLT (solo lectura para monitor NOC; definir localmente sin subir al repositorio)
    'adminolt_base_url' => 'https://wave.adminolt.com',
    'adminolt_user' => '',
    'adminolt_password' => '',
];
