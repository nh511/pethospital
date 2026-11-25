package com.pethospital.health;

import java.time.InstantSource;
import java.time.LocalDate;
import java.time.ZoneId;
import org.springframework.stereotype.Component;

@Component
public final class GuideViewDate {
    private static final ZoneId SHANGHAI = ZoneId.of("Asia/Shanghai");

    private final InstantSource time;

    public GuideViewDate(InstantSource time) {
        this.time = time;
    }

    public LocalDate today() {
        return LocalDate.ofInstant(time.instant(), SHANGHAI);
    }
}
