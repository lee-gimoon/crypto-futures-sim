package com.cryptofuturessim;

import com.cryptofuturessim.config.AppProperties;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.properties.EnableConfigurationProperties;

@SpringBootApplication
@EnableConfigurationProperties(AppProperties.class)
public class CryptoFuturesSpringApplication {

    public static void main(String[] args) {
        SpringApplication.run(CryptoFuturesSpringApplication.class, args);
    }
}
