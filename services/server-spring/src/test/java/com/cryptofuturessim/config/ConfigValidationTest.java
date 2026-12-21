package com.cryptofuturessim.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.greaterThanOrEqualTo;
import static org.hamcrest.Matchers.not;
import static org.hamcrest.Matchers.emptyOrNullString;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.context.properties.source.ConfigurationPropertySources;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.env.MapPropertySource;
import org.springframework.core.env.PropertySource;
import org.springframework.core.env.SimpleCommandLinePropertySource;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.env.SystemEnvironmentPropertySource;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:configtest;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "JWT_SECRET=valid-test-secret-0123456789abcdef",
        "MARKET_MODE=mock"
})
@AutoConfigureMockMvc
class ConfigValidationTest {

    @Autowired
    private MockMvc mockMvc;

    @Test
    void rejectsMissingJwtSecret() {
        assertThatThrownBy(() -> AppProperties.validateJwtSecret(null))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("JWT_SECRET");

        assertThatThrownBy(() -> AppProperties.validateJwtSecret("   "))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("JWT_SECRET");
    }

    @Test
    void rejectsShortJwtSecretUnder16Chars() {
        assertThatThrownBy(() -> AppProperties.validateJwtSecret("123456789012345"))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("JWT_SECRET");
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "replace-with-secure-random-secret-at-least-32-chars",
            "crypto-futures-sim-local-dev-jwt-secret-key-32bytes",
            "your-secret-key",
            "change-me-in-production",
            "changeme-changeme-changeme",
            "REPLACE-WITH-custom-value-123456",
            "Replace-With-Another-Secret-Value"
    })
    void rejectsPlaceholderJwtSecrets(String candidate) {
        assertThatThrownBy(() -> AppProperties.validateJwtSecret(candidate))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("JWT_SECRET");
    }

    @Test
    void accepts16CharNonPlaceholderJwtSecret() {
        assertThat(AppProperties.validateJwtSecret("  abcdefghijklmnop  "))
                .isEqualTo("abcdefghijklmnop");
    }

    @Test
    void rootDotenvIgnoresPortAndDatabaseUrlWhileInheritingJwtSecret(@TempDir Path tempRepo)
            throws IOException {
        Path rootDotenv = tempRepo.resolve(".env");
        Files.writeString(rootDotenv, """
                # root comment
                PORT=4000
                DATABASE_URL="file:./dev.db"
                JWT_SECRET="valid-test-secret-012345"
                MARKET_MODE=mock
                """, StandardCharsets.UTF_8);

        Path springDir = tempRepo.resolve("services").resolve("server-spring");
        Files.createDirectories(springDir);
        Path springDotenv = springDir.resolve(".env");

        Map<String, Object> rootOnly = DotenvEnvironmentPostProcessor.loadMergedDotenv(springDotenv, rootDotenv);
        assertThat(rootOnly)
                .containsEntry("JWT_SECRET", "valid-test-secret-012345")
                .containsEntry("MARKET_MODE", "mock")
                .doesNotContainKeys("PORT", "SERVER_PORT", "DATABASE_URL", "SPRING_DATASOURCE_URL", "server.port");

        Files.writeString(springDotenv, """
                # spring override
                SPRING_PORT=8091
                MARKET_MODE='live'
                """, StandardCharsets.UTF_8);

        Map<String, Object> merged = DotenvEnvironmentPostProcessor.loadMergedDotenv(springDotenv, rootDotenv);
        assertThat(merged)
                .containsEntry("JWT_SECRET", "valid-test-secret-012345")
                .containsEntry("MARKET_MODE", "live")
                .containsEntry("SPRING_PORT", "8091")
                .containsEntry("server.port", "8091")
                .doesNotContainKeys("PORT", "SERVER_PORT", "DATABASE_URL", "SPRING_DATASOURCE_URL");
    }

    @Test
    void postProcessEnvironmentRemovesDotenvSpringPortWhenOsServerPortIsSet(@TempDir Path tempRepo)
            throws IOException {
        Path springDotenv = writeSpringDotenv(tempRepo, """
                SPRING_PORT=8091
                JWT_SECRET=dotenv-secret-0123456789
                """);
        StandardEnvironment environment = cleanStandardEnvironment(Map.of("SERVER_PORT", "9090"));

        new DotenvEnvironmentPostProcessor()
                .postProcessEnvironment(environment, springDotenv, tempRepo.resolve(".env"));

        PropertySource<?> dotenvSource = environment.getPropertySources()
                .get(DotenvEnvironmentPostProcessor.PROPERTY_SOURCE_NAME);
        assertThat(dotenvSource).isNotNull();
        assertThat(dotenvSource.containsProperty("server.port")).isFalse();
        assertThat(dotenvSource.containsProperty("SPRING_PORT")).isFalse();
        assertThat(dotenvSource.getProperty("JWT_SECRET")).isEqualTo("dotenv-secret-0123456789");
        assertThat(environment.resolvePlaceholders("${SPRING_PORT:${SERVER_PORT:8080}}"))
                .isEqualTo("9090");
        assertThat(environment.resolvePlaceholders("${server.port:${SPRING_PORT:${SERVER_PORT:8080}}}"))
                .isEqualTo("9090");
    }

    @Test
    void postProcessEnvironmentLetsCommandLineSpringPortOverrideDotenv(@TempDir Path tempRepo)
            throws IOException {
        Path springDotenv = writeSpringDotenv(tempRepo, """
                SPRING_PORT=8091
                JWT_SECRET=dotenv-secret-0123456789
                """);
        StandardEnvironment environment = cleanStandardEnvironment(Map.of());
        environment.getPropertySources().addFirst(
                new SimpleCommandLinePropertySource("commandLineArgs", "--SPRING_PORT=9092")
        );

        new DotenvEnvironmentPostProcessor()
                .postProcessEnvironment(environment, springDotenv, tempRepo.resolve(".env"));

        PropertySource<?> dotenvSource = environment.getPropertySources()
                .get(DotenvEnvironmentPostProcessor.PROPERTY_SOURCE_NAME);
        assertThat(dotenvSource).isNotNull();
        assertThat(dotenvSource.containsProperty("server.port")).isFalse();
        assertThat(environment.getProperty("SPRING_PORT")).isEqualTo("9092");
        assertThat(environment.resolvePlaceholders("${SPRING_PORT:${SERVER_PORT:8080}}"))
                .isEqualTo("9092");
        assertThat(environment.resolvePlaceholders("${server.port:${SPRING_PORT:${SERVER_PORT:8080}}}"))
                .isEqualTo("9092");
    }

    @Test
    void postProcessEnvironmentLetsInlinedTestPropertiesOverrideDotenv(@TempDir Path tempRepo)
            throws IOException {
        Path springDotenv = writeSpringDotenv(tempRepo, """
                SPRING_PORT=8091
                JWT_SECRET=dotenv-secret-0123456789
                """);

        StandardEnvironment withSpringPort = cleanStandardEnvironment(Map.of());
        withSpringPort.getPropertySources().addFirst(
                new MapPropertySource("InlinedTestProperties", Map.of("SPRING_PORT", "9093"))
        );
        new DotenvEnvironmentPostProcessor()
                .postProcessEnvironment(withSpringPort, springDotenv, tempRepo.resolve(".env"));
        PropertySource<?> dotenvWithSpringPort = withSpringPort.getPropertySources()
                .get(DotenvEnvironmentPostProcessor.PROPERTY_SOURCE_NAME);
        assertThat(dotenvWithSpringPort).isNotNull();
        assertThat(dotenvWithSpringPort.containsProperty("server.port")).isFalse();
        assertThat(withSpringPort.getProperty("SPRING_PORT")).isEqualTo("9093");
        assertThat(withSpringPort.resolvePlaceholders("${SPRING_PORT:${SERVER_PORT:8080}}"))
                .isEqualTo("9093");

        StandardEnvironment withServerPort = cleanStandardEnvironment(Map.of());
        withServerPort.getPropertySources().addFirst(
                new MapPropertySource("InlinedTestProperties", Map.of("server.port", "9094"))
        );
        new DotenvEnvironmentPostProcessor()
                .postProcessEnvironment(withServerPort, springDotenv, tempRepo.resolve(".env"));
        PropertySource<?> dotenvWithServerPort = withServerPort.getPropertySources()
                .get(DotenvEnvironmentPostProcessor.PROPERTY_SOURCE_NAME);
        assertThat(dotenvWithServerPort).isNotNull();
        assertThat(dotenvWithServerPort.containsProperty("server.port")).isFalse();
        assertThat(dotenvWithServerPort.containsProperty("SPRING_PORT")).isFalse();
        assertThat(withServerPort.getProperty("server.port")).isEqualTo("9094");
        assertThat(withServerPort.resolvePlaceholders("${server.port:${SPRING_PORT:${SERVER_PORT:8080}}}"))
                .isEqualTo("9094");
    }

    @Test
    void postProcessEnvironmentKeepsDotenvSpringPortDespiteApplicationYmlAndAttachedConfigSources(
            @TempDir Path tempRepo
    ) throws IOException {
        Path springDotenv = writeSpringDotenv(tempRepo, """
                SPRING_PORT=8091
                JWT_SECRET=dotenv-secret-0123456789
                """);
        StandardEnvironment environment = cleanStandardEnvironment(Map.of());
        environment.getPropertySources().addLast(new MapPropertySource(
                "applicationYml",
                Map.of(
                        "server.port", "${SPRING_PORT:${SERVER_PORT:8080}}",
                        "app.port", "${server.port:${SPRING_PORT:${SERVER_PORT:8080}}}"
                )
        ));
        ConfigurationPropertySources.attach(environment);

        new DotenvEnvironmentPostProcessor()
                .postProcessEnvironment(environment, springDotenv, tempRepo.resolve(".env"));

        PropertySource<?> dotenvSource = environment.getPropertySources()
                .get(DotenvEnvironmentPostProcessor.PROPERTY_SOURCE_NAME);
        assertThat(dotenvSource).isNotNull();
        assertThat(dotenvSource.getProperty("SPRING_PORT")).isEqualTo("8091");
        assertThat(dotenvSource.getProperty("server.port")).isEqualTo("8091");
        assertThat(environment.getProperty("server.port")).isEqualTo("8091");
        assertThat(environment.getProperty("app.port")).isEqualTo("8091");
    }

    private static Path writeSpringDotenv(Path tempRepo, String content) throws IOException {
        Path springDir = tempRepo.resolve("services").resolve("server-spring");
        Files.createDirectories(springDir);
        Path springDotenv = springDir.resolve(".env");
        Files.writeString(springDotenv, content, StandardCharsets.UTF_8);
        return springDotenv;
    }

    private static StandardEnvironment cleanStandardEnvironment(Map<String, Object> osEnv) {
        StandardEnvironment environment = new StandardEnvironment();
        environment.getPropertySources().replace(
                StandardEnvironment.SYSTEM_PROPERTIES_PROPERTY_SOURCE_NAME,
                new MapPropertySource(StandardEnvironment.SYSTEM_PROPERTIES_PROPERTY_SOURCE_NAME, Map.of())
        );
        environment.getPropertySources().replace(
                StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME,
                new SystemEnvironmentPropertySource(
                        StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME,
                        osEnv
                )
        );
        return environment;
    }

    @Test
    void healthEndpointReturnsExpectedContract() throws Exception {
        mockMvc.perform(get("/api/health"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.feedSource").value("SIMULATED_FALLBACK"))
                .andExpect(jsonPath("$.uptimeSec").isNumber())
                .andExpect(jsonPath("$.uptimeSec").value(greaterThanOrEqualTo(0)))
                .andExpect(jsonPath("$.symbols", contains("BTCUSDT", "ETHUSDT", "SOLUSDT")));
    }

    @Test
    void unknownEndpointReturns404WithUnifiedErrorBody() throws Exception {
        mockMvc.perform(get("/api/does-not-exist"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error.code").value("NOT_FOUND"))
                .andExpect(jsonPath("$.error.message").value("요청한 경로를 찾을 수 없습니다."))
                .andExpect(jsonPath("$.error.details").doesNotExist());
    }

    @Test
    void copilotSessionsStubReturns503WithCopilotUnavailable() throws Exception {
        mockMvc.perform(get("/api/copilot/sessions"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.error.code").value("COPILOT_UNAVAILABLE"))
                .andExpect(jsonPath("$.error.message", not(emptyOrNullString())));
    }
}
