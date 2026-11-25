package com.pethospital;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.pethospital.shared.HospitalController;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest(properties = {
    "spring.autoconfigure.exclude=org.springframework.boot.autoconfigure.jdbc.DataSourceAutoConfiguration,org.springframework.boot.autoconfigure.flyway.FlywayAutoConfiguration",
    "identity.jwt.allow-ephemeral=true", "hospital.latitude=31.2304", "hospital.longitude=121.4737"
})
@AutoConfigureMockMvc
class HospitalLocationTest {
    @Autowired MockMvc mvc;

    @Test void publicMapUsesExplicitGcj02CoordinatesWithoutClientLocation() throws Exception {
        mvc.perform(get("/api/v1/hospital")).andExpect(status().isOk())
            .andExpect(jsonPath("$.data.latitude").value(31.2304))
            .andExpect(jsonPath("$.data.longitude").value(121.4737))
            .andExpect(jsonPath("$.data.mapCoordinateSystem").value("GCJ02"));
    }
    @Test void coordinatesAreOptionalPairedFiniteAndBounded() {
        var absent = new HospitalController("测试医院", "测试地址", "", "", "", "").get().data();
        assertThat(absent.latitude()).isNull();
        assertThat(absent.longitude()).isNull();
        var zero = new HospitalController("测试医院", "测试地址", "", "", "0", "0").get().data();
        assertThat(zero.latitude()).isZero();
        for (String[] values : new String[][] {{"31", ""}, {"", "121"}, {"NaN", "121"}, {"91", "121"}, {"31", "181"}, {"bad", "121"}}) {
            assertThatThrownBy(() -> new HospitalController("测试医院", "测试地址", "", "", values[0], values[1]))
                .isInstanceOf(IllegalArgumentException.class);
        }
    }
}
