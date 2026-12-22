package com.cryptofuturessim.config;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.env.EnvironmentPostProcessor;
import org.springframework.core.Ordered;
import org.springframework.core.env.ConfigurableEnvironment;
import org.springframework.core.env.MapPropertySource;
import org.springframework.core.env.MutablePropertySources;
import org.springframework.core.env.PropertySource;
import org.springframework.core.env.StandardEnvironment;

public class DotenvEnvironmentPostProcessor implements EnvironmentPostProcessor, Ordered {

    static final String PROPERTY_SOURCE_NAME = "cryptofuturessimDotenv";
    private static final String CONFIGURATION_PROPERTIES_SOURCE_NAME = "configurationProperties";

    private static final Path SPRING_MODULE_RELATIVE = Path.of("services", "server-spring");

    private static final Set<String> ROOT_ALLOWLIST = Set.of(
            "JWT_SECRET",
            "MARKET_MODE",
            "MOCK_AUTO_TICK",
            "ENABLE_TEST_CONTROLS",
            "CLIENT_ORIGIN",
            "TRUST_PROXY",
            "NODE_ENV"
    );

    @Override
    public int getOrder() {
        return Ordered.LOWEST_PRECEDENCE;
    }

    @Override
    public void postProcessEnvironment(
            ConfigurableEnvironment environment,
            SpringApplication application
    ) {
        Path cwd = Path.of(System.getProperty("user.dir")).toAbsolutePath().normalize();
        Path repoRoot = resolveRepoRoot(cwd);
        Path springDotenv = repoRoot.resolve(SPRING_MODULE_RELATIVE).resolve(".env");
        Path rootDotenv = repoRoot.resolve(".env");

        postProcessEnvironment(environment, springDotenv, rootDotenv);
    }

    void postProcessEnvironment(
            ConfigurableEnvironment environment,
            Path springDotenv,
            Path rootDotenv
    ) {
        Map<String, Object> merged = loadMergedDotenv(springDotenv, rootDotenv);
        if (merged.isEmpty()) {
            return;
        }

        MutablePropertySources sources = environment.getPropertySources();
        String anchorSourceName = resolveAnchorSourceName(sources);
        PortOverrides overrides = findPrecedingPortOverrides(sources, anchorSourceName);
        if (overrides.hasAnyPortOverride()) {
            merged.remove("server.port");
        }
        if (overrides.hasServerPortOverride() && !overrides.hasSpringPortOverride()) {
            merged.remove("SPRING_PORT");
        }
        if (merged.isEmpty()) {
            return;
        }

        MapPropertySource propertySource = new MapPropertySource(PROPERTY_SOURCE_NAME, merged);
        if (anchorSourceName != null) {
            sources.addAfter(anchorSourceName, propertySource);
        } else {
            sources.addLast(propertySource);
        }
    }

    public static Map<String, Object> loadMergedDotenv(Path springDotenv, Path rootDotenv) {
        Map<String, Object> merged = new LinkedHashMap<>();

        if (rootDotenv != null && Files.isRegularFile(rootDotenv)) {
            Map<String, String> rootEntries = parseDotenv(rootDotenv);
            for (Map.Entry<String, String> entry : rootEntries.entrySet()) {
                if (ROOT_ALLOWLIST.contains(entry.getKey())) {
                    merged.put(entry.getKey(), entry.getValue());
                }
            }
        }

        if (springDotenv != null && Files.isRegularFile(springDotenv)) {
            Map<String, String> springEntries = parseDotenv(springDotenv);
            merged.putAll(springEntries);
            String springPort = springEntries.get("SPRING_PORT");
            if (springPort != null && !springPort.isBlank()) {
                merged.put("server.port", springPort);
            }
        }

        return merged;
    }

    private static Path resolveRepoRoot(Path cwd) {
        if (cwd.endsWith(SPRING_MODULE_RELATIVE)
                && cwd.getParent() != null
                && cwd.getParent().getParent() != null) {
            return cwd.getParent().getParent();
        }
        return cwd;
    }

    private static String resolveAnchorSourceName(MutablePropertySources sources) {
        if (sources.contains(StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME)) {
            return StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME;
        }
        if (sources.contains(StandardEnvironment.SYSTEM_PROPERTIES_PROPERTY_SOURCE_NAME)) {
            return StandardEnvironment.SYSTEM_PROPERTIES_PROPERTY_SOURCE_NAME;
        }
        return null;
    }

    private static PortOverrides findPrecedingPortOverrides(
            MutablePropertySources sources,
            String anchorSourceName
    ) {
        boolean hasServerPort = false;
        boolean hasSpringPort = false;

        for (PropertySource<?> source : sources) {
            String name = source.getName();
            if (!PROPERTY_SOURCE_NAME.equals(name)
                    && !CONFIGURATION_PROPERTIES_SOURCE_NAME.equals(name)) {
                if (source.containsProperty("server.port")
                        || source.containsProperty("SERVER_PORT")) {
                    hasServerPort = true;
                }
                if (source.containsProperty("SPRING_PORT")) {
                    hasSpringPort = true;
                }
            }
            if (anchorSourceName != null && anchorSourceName.equals(name)) {
                break;
            }
        }

        return new PortOverrides(hasServerPort, hasSpringPort);
    }

    private record PortOverrides(boolean hasServerPortOverride, boolean hasSpringPortOverride) {
        boolean hasAnyPortOverride() {
            return hasServerPortOverride || hasSpringPortOverride;
        }
    }

    private static Map<String, String> parseDotenv(Path path) {
        Map<String, String> entries = new LinkedHashMap<>();
        List<String> lines;
        try {
            lines = Files.readAllLines(path, StandardCharsets.UTF_8);
        } catch (IOException ex) {
            throw new UncheckedIOException("Failed to read .env file: " + path, ex);
        }

        for (String rawLine : lines) {
            String line = rawLine.trim();
            if (line.isEmpty() || line.startsWith("#")) {
                continue;
            }
            int eqIndex = line.indexOf('=');
            if (eqIndex <= 0) {
                continue;
            }
            String key = line.substring(0, eqIndex).trim();
            String value = stripSurroundingQuotes(line.substring(eqIndex + 1).trim());
            if (!key.isEmpty()) {
                entries.put(key, value);
            }
        }
        return entries;
    }

    private static String stripSurroundingQuotes(String value) {
        if (value.length() >= 2) {
            char first = value.charAt(0);
            char last = value.charAt(value.length() - 1);
            if ((first == '"' && last == '"') || (first == '\'' && last == '\'')) {
                return value.substring(1, value.length() - 1);
            }
        }
        return value;
    }
}
