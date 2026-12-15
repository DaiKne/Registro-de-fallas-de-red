<?php
declare(strict_types=1);

/**
 * Loads API configuration with precedence: environment variables -> local config file -> XAMPP defaults.
 */
final class Config
{
    /**
     * @return array{
     *   db_host: string,
     *   db_port: int,
     *   db_name: string,
     *   db_user: string,
     *   db_pass: string,
     *   db_charset: string,
     *   timezone: string,
     *   cors_allowed_origins: array<int, string>,
     *   cierres_json_path: string,
     *   sae_base_url: string,
     *   sae_empresa: string,
     *   sae_user: string,
     *   sae_password: string,
     *   adminolt_base_url: string,
     *   adminolt_user: string,
     *   adminolt_password: string,
     *   auth_token_secret: string
     * }
     */
    public static function load(?string $localConfigPath = null): array
    {
        $config = [
            'db_host' => '127.0.0.1',
            'db_port' => 3306,
            'db_name' => 'registros_noc',
            'db_user' => 'root',
            'db_pass' => '',
            'db_charset' => 'utf8mb4',
            'timezone' => 'America/Caracas',
            'cors_allowed_origins' => ['*'],
            'cierres_json_path' => dirname(__DIR__) . '/data/cierres_jornada.json',
            'sae_base_url' => 'https://fibextelecom.saeplus.com',
            'sae_empresa' => 'wave',
            'sae_user' => '',
            'sae_password' => '',
            'adminolt_base_url' => 'https://wave.adminolt.com',
            'adminolt_user' => '',
            'adminolt_password' => '',
            'auth_token_secret' => '',
        ];

        $configPath = $localConfigPath ?? dirname(__DIR__) . '/config.local.php';
        if ($configPath !== '' && is_file($configPath)) {
            $loaded = require $configPath;
            if (is_array($loaded)) {
                $config = array_merge($config, $loaded);
            }
        }

        $envStringKeys = [
            'DB_HOST' => 'db_host',
            'DB_NAME' => 'db_name',
            'DB_USER' => 'db_user',
            'APP_TIMEZONE' => 'timezone',
            'SAE_BASE_URL' => 'sae_base_url',
            'SAE_EMPRESA' => 'sae_empresa',
            'SAE_USER' => 'sae_user',
            'ADMINOLT_BASE_URL' => 'adminolt_base_url',
            'ADMINOLT_USER' => 'adminolt_user',
        ];
        foreach ($envStringKeys as $envKey => $configKey) {
            $val = self::readEnv($envKey);
            if ($val !== null && trim($val) !== '') {
                $config[$configKey] = trim($val);
            }
        }

        $dbPortEnv = self::readEnv('DB_PORT');
        if ($dbPortEnv !== null && trim($dbPortEnv) !== '') {
            $port = (int) trim($dbPortEnv);
            if ($port > 0) {
                $config['db_port'] = $port;
            }
        }

        $dbPassEnv = self::readEnv('DB_PASS');
        if ($dbPassEnv !== null) {
            $config['db_pass'] = $dbPassEnv;
        }

        $corsEnv = self::readEnv('CORS_ALLOWED_ORIGINS');
        if ($corsEnv !== null) {
            $config['cors_allowed_origins'] = self::normalizeOrigins($corsEnv);
        }

        $cierresJsonEnv = self::readEnv('CIERRES_JSON_PATH');
        if ($cierresJsonEnv !== null) {
            $config['cierres_json_path'] = trim($cierresJsonEnv);
        }

        $saePassEnv = self::readEnv('SAE_PASSWORD');
        if ($saePassEnv !== null) {
            $config['sae_password'] = $saePassEnv;
        }

        $adminOltPassEnv = self::readEnv('ADMINOLT_PASSWORD');
        if ($adminOltPassEnv !== null) {
            $config['adminolt_password'] = $adminOltPassEnv;
        }

        $authSecretEnv = self::readEnv('AUTH_TOKEN_SECRET');
        if ($authSecretEnv !== null) {
            $config['auth_token_secret'] = trim($authSecretEnv);
        }

        $config['db_host'] = (string) $config['db_host'];
        $config['db_port'] = (int) $config['db_port'];
        $config['db_name'] = (string) $config['db_name'];
        $config['db_user'] = (string) $config['db_user'];
        $config['db_pass'] = (string) $config['db_pass'];
        $config['db_charset'] = (string) $config['db_charset'];
        $config['timezone'] = (string) $config['timezone'];
        $config['cors_allowed_origins'] = self::normalizeOrigins($config['cors_allowed_origins']);
        $config['cierres_json_path'] = trim((string) ($config['cierres_json_path'] ?? ''));
        $config['sae_base_url'] = trim((string) ($config['sae_base_url'] ?? 'https://fibextelecom.saeplus.com'));
        $config['sae_empresa'] = trim((string) ($config['sae_empresa'] ?? 'wave'));
        $config['sae_user'] = trim((string) ($config['sae_user'] ?? ''));
        $config['sae_password'] = (string) ($config['sae_password'] ?? '');
        $adminOltBaseUrl = rtrim(trim((string) ($config['adminolt_base_url'] ?? 'https://wave.adminolt.com')), '/');
        $config['adminolt_base_url'] = $adminOltBaseUrl !== '' ? $adminOltBaseUrl : 'https://wave.adminolt.com';
        $config['adminolt_user'] = trim((string) ($config['adminolt_user'] ?? ''));
        $config['adminolt_password'] = (string) ($config['adminolt_password'] ?? '');
        $config['auth_token_secret'] = trim((string) ($config['auth_token_secret'] ?? ''));

        return $config;
    }

    private static function readEnv(string $name): ?string
    {
        $val = getenv($name);
        if ($val !== false) {
            return (string) $val;
        }
        if (array_key_exists($name, $_ENV)) {
            return (string) $_ENV[$name];
        }
        if (array_key_exists($name, $_SERVER)) {
            return (string) $_SERVER[$name];
        }
        return null;
    }

    /**
     * @return array<int, string>
     */
    private static function normalizeOrigins(mixed $value): array
    {
        $items = is_string($value) ? explode(',', $value) : (is_array($value) ? $value : []);
        $normalized = [];
        foreach ($items as $item) {
            $trimmed = trim((string) $item);
            if ($trimmed !== '') {
                $normalized[] = $trimmed;
            }
        }
        return array_values(array_unique($normalized));
    }
}
