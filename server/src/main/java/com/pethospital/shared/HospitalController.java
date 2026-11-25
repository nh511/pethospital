package com.pethospital.shared;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.*;
@RestController
@RequestMapping("/api/v1/hospital")
public class HospitalController {
 private final HospitalInfo info;
 public HospitalController(@Value("${hospital.name}") String name,@Value("${hospital.address}") String address,
  @Value("${hospital.phone}") String phone,@Value("${hospital.business-hours}") String hours,
  @Value("${hospital.latitude:}") String latitude,@Value("${hospital.longitude:}") String longitude) {
  Double lat = coordinate(latitude, -90, 90);
  Double lon = coordinate(longitude, -180, 180);
  if ((lat == null) != (lon == null)) throw new IllegalArgumentException("医院地图经纬度必须同时配置，坐标系为GCJ02");
  info=new HospitalInfo(name,address,phone,hours,lat,lon,"GCJ02");
 }
 @GetMapping public ApiResponse<HospitalInfo> get(){ return ApiResponse.ok(info); }
 private static Double coordinate(String text,double min,double max) {
  if (text == null || text.isBlank()) return null;
  try {
   double value=Double.parseDouble(text.strip());
   if (!Double.isFinite(value) || value<min || value>max) throw new NumberFormatException();
   return value;
  } catch (NumberFormatException invalid) { throw new IllegalArgumentException("医院地图坐标超出有效范围",invalid); }
 }
 public record HospitalInfo(String name,String address,String phone,String businessHours,
  Double latitude,Double longitude,String mapCoordinateSystem) { }
}

