import os
import shutil
import subprocess
import sys

import bpy
from mathutils import Vector


def make_material(name, color, emission=0.0, roughness=0.8):
    material = bpy.data.materials.new(name)
    material.diffuse_color = (*color, 1.0)
    material.use_nodes = True
    shader = material.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (*color, 1.0)
    shader.inputs["Roughness"].default_value = roughness
    if emission:
        shader.inputs["Emission Color"].default_value = (*color, 1.0)
        shader.inputs["Emission Strength"].default_value = emission
    return material


def cube(name, location, scale, material, bevel=0.0):
    bpy.ops.mesh.primitive_cube_add(size=1, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.data.materials.append(material)
    if bevel:
        modifier = obj.modifiers.new("Soft edges", "BEVEL")
        modifier.width = bevel
        modifier.segments = 2
        obj.modifiers.new("Weighted corners", "WEIGHTED_NORMAL")
    return obj


def sphere(name, location, scale, material, parent=None):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=20, ring_count=12, radius=1.0, location=(0, 0, 0))
    obj = bpy.context.object
    obj.name = name
    obj.scale = scale
    obj.data.materials.append(material)
    for polygon in obj.data.polygons:
        polygon.use_smooth = True
    if parent:
        obj.parent = parent
        obj.location = location
    else:
        obj.location = location
    return obj


def look_at(obj, point):
    obj.rotation_euler = (Vector(point) - obj.location).to_track_quat("-Z", "Y").to_euler()


def animate_linear(obj, data_path, index, first, last, start_frame, end_frame):
    values = ((start_frame, first), (end_frame, last))
    for frame, value in values:
        if data_path == "location":
            obj.location[index] = value
        else:
            obj.rotation_euler[index] = value
        obj.keyframe_insert(data_path=data_path, index=index, frame=frame)


def main(prompt="", requested_output=None):
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for datablocks in (bpy.data.meshes, bpy.data.curves, bpy.data.materials, bpy.data.cameras, bpy.data.lights):
        for datablock in list(datablocks):
            if datablock.users == 0:
                datablocks.remove(datablock)

    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.eevee.taa_render_samples = 16
    scene.render.resolution_x = 576
    scene.render.resolution_y = 1024
    scene.render.resolution_percentage = 100
    scene.render.fps = 15
    scene.frame_start = 1
    scene.frame_end = 225
    scene.render.image_settings.color_mode = "RGB"
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False
    scene.render.image_settings.color_depth = "8"
    output_path = os.path.abspath(requested_output or "storage/exports/ClipPilot-Blender-Dhaka-15s.mp4")
    frame_dir = os.path.abspath("storage/exports/blender-frames")
    os.makedirs(frame_dir, exist_ok=True)
    scene.render.filepath = os.path.join(frame_dir, "frame_")
    scene.view_settings.view_transform = "AgX"

    world = bpy.data.worlds.new("Blue hour sky") if not bpy.data.worlds else bpy.data.worlds[0]
    scene.world = world
    world.use_nodes = True
    background = world.node_tree.nodes.get("Background")
    words = prompt.lower()
    forest_theme = any(word in words for word in ("forest", "jungle", "woodland", "trees", "bon", "jongol"))
    night_theme = any(word in words for word in ("night", "moon", "evening", "stars", "rat", "raat"))
    background.inputs["Color"].default_value = (0.004, 0.012, 0.04, 1.0) if night_theme else (0.018, 0.045, 0.12, 1.0)
    background.inputs["Strength"].default_value = 0.45

    water = make_material("Deep teal water", (0.018, 0.07, 0.17) if night_theme else (0.025, 0.18, 0.25), roughness=0.28)
    bank = make_material("Warm river bank", (0.10, 0.22, 0.11) if forest_theme else (0.22, 0.16, 0.12))
    building = make_material("Distant indigo buildings", (0.025, 0.045, 0.10) if night_theme else (0.055, 0.08, 0.16))
    windows = make_material("A few warm windows", (1.0, 0.43, 0.12), emission=2.0)
    hull_material = make_material("Boat timber", (0.19, 0.075, 0.035))
    sail_material = make_material("Sail fabric", (0.92, 0.72, 0.43))
    glow = make_material("Sun or moon glow", (0.65, 0.78, 1.0) if night_theme else (1.0, 0.35, 0.08), emission=3.0)
    shimmer = make_material("Water shimmer", (0.22, 0.64, 0.68), emission=0.35)
    leaves = make_material("Cartoon forest canopy", (0.10, 0.36, 0.17))
    trunks = make_material("Forest tree trunks", (0.20, 0.09, 0.04))
    duck = make_material("Original yellow cartoon duck", (1.0, 0.63, 0.08), roughness=0.55)
    beak = make_material("Duck orange beak", (1.0, 0.20, 0.025))
    eye = make_material("Duck eye whites", (1.0, 0.95, 0.8))
    pupil = make_material("Duck pupils", (0.018, 0.012, 0.03))

    cube("River surface", (0, 2, -0.55), (30, 28, 0.5), water)
    cube("Far river bank", (0, 9, -0.15), (30, 2.4, 0.8), bank)

    # Choose a city or forest storybook backdrop from prompt keywords.
    for index in range(19):
        x = -10.0 + index * 1.1
        height = 1.2 + ((index * 17) % 9) * 0.27
        if forest_theme:
            cube(f"Forest trunk {index + 1}", (x, 8.6, height * 0.3), (0.24, 0.28, height * 0.6), trunks)
            sphere(f"Rounded tree top {index + 1}", (x, 8.6, height * 0.9), (0.66, 0.58, 0.85), leaves)
        else:
            depth = 0.65 + (index % 3) * 0.12
            cube(f"Dhaka skyline block {index + 1}", (x, 8.6, height / 2 - 0.1), (0.85, depth, height), building, 0.035)
        if index % 2 == 0 and not forest_theme and not night_theme:
            for row in range(2):
                for col in range(2):
                    cube(f"Window {index}-{row}-{col}", (x - 0.22 + col * 0.4, 8.22, 0.35 + row * 0.42), (0.11, 0.035, 0.13), windows)

    bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=16, radius=1.0, location=(0.2, 8.1, 3.4))
    sun = bpy.context.object
    sun.name = "Rising amber sun"
    sun.scale = (1.2, 0.18, 1.2)
    sun.data.materials.append(glow)
    animate_linear(sun, "location", 2, 2.6, 4.3, 1, 225)

    # A simple low wooden boat with a triangular cloth sail.
    vertices = [(-1.3, -0.35, 0), (1.3, -0.35, 0), (0.92, 0.32, 0), (-0.92, 0.32, 0), (-1.3, -0.35, 0.22), (1.3, -0.35, 0.22), (0.92, 0.32, 0.22), (-0.92, 0.32, 0.22)]
    faces = [(0, 1, 2, 3), (4, 5, 1, 0), (5, 6, 2, 1), (6, 7, 3, 2), (7, 4, 0, 3), (4, 7, 6, 5)]
    mesh = bpy.data.meshes.new("Boat hull mesh")
    mesh.from_pydata(vertices, [], faces)
    mesh.materials.append(hull_material)
    boat = bpy.data.objects.new("Slow gliding wooden boat", mesh)
    scene.collection.objects.link(boat)
    boat.location = (-5.5, -1.4, -0.34)
    animate_linear(boat, "location", 0, -5.5, 5.5, 1, 225)
    for frame, tilt in ((1, -0.025), (56, 0.02), (112, -0.018), (168, 0.025), (225, -0.025)):
        boat.rotation_euler[1] = tilt
        boat.keyframe_insert(data_path="rotation_euler", index=1, frame=frame)

    mast = cube("Boat mast", (0, 0, 0), (0.045, 0.045, 1.9), hull_material)
    mast.parent = boat
    mast.location = (-0.62, 0.1, 1.05)
    sail_mesh = bpy.data.meshes.new("Triangular sail mesh")
    sail_mesh.from_pydata([(-0.64, 0.12, 0.25), (-0.64, 0.12, 1.82), (-1.42, 0.12, 0.35)], [], [(0, 1, 2)])
    sail_mesh.materials.append(sail_material)
    sail = bpy.data.objects.new("Soft golden sail", sail_mesh)
    scene.collection.objects.link(sail)
    sail.parent = boat

    # A small original cartoon duck gives the boat a friendly story character.
    sphere("Duck body", (0.45, 0.0, 0.66), (0.36, 0.30, 0.48), duck, boat)
    sphere("Duck head", (0.47, -0.02, 1.14), (0.39, 0.34, 0.38), duck, boat)
    sphere("Duck left eye", (0.31, -0.325, 1.21), (0.095, 0.055, 0.11), eye, boat)
    sphere("Duck right eye", (0.62, -0.325, 1.21), (0.095, 0.055, 0.11), eye, boat)
    sphere("Duck left pupil", (0.33, -0.377, 1.20), (0.042, 0.026, 0.055), pupil, boat)
    sphere("Duck right pupil", (0.64, -0.377, 1.20), (0.042, 0.026, 0.055), pupil, boat)
    sphere("Duck beak", (0.47, -0.40, 1.05), (0.18, 0.12, 0.10), beak, boat)
    sphere("Duck wing", (0.75, -0.02, 0.66), (0.19, 0.20, 0.28), sail_material, boat)

    # Thin, varied highlights suggest slow ripples without a costly simulation.
    for index in range(23):
        x = -9.5 + (index % 8) * 2.7
        y = -7.0 + (index // 8) * 2.0
        length = 0.5 + (index % 4) * 0.22
        line = cube(f"Water glint {index + 1}", (x, y, -0.275), (length, 0.025, 0.012), shimmer)
        animate_linear(line, "location", 0, x - 0.3, x + 0.3, 1, 225)

    # Camera and soft light.
    bpy.ops.object.light_add(type="AREA", location=(-5, -3, 8))
    key = bpy.context.object
    key.name = "Warm sunrise key light"
    key.data.energy = 1500
    key.data.shape = "DISK"
    key.data.size = 9
    look_at(key, (0, 2, 0))

    bpy.ops.object.camera_add(location=(0, -16, 6.5))
    camera = bpy.context.object
    camera.name = "Gentle portrait camera move"
    camera.data.type = "ORTHO"
    camera.data.ortho_scale = 15.8
    look_at(camera, (0, 1.2, 1.4))
    scene.camera = camera
    animate_linear(camera, "location", 0, -0.45, 0.45, 1, 225)

    scene.frame_set(1)
    bpy.ops.render.render(animation=True)
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("FFmpeg is required to combine the rendered frames into MP4.")
    subprocess.run([
        ffmpeg, "-y", "-framerate", str(scene.render.fps),
        "-i", os.path.join(frame_dir, "frame_%04d.png"),
        "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "22",
        "-pix_fmt", "yuv420p", "-movflags", "+faststart", output_path,
    ], check=True)
    shutil.rmtree(frame_dir, ignore_errors=True)
    print(f"Rendered local Blender animation to {output_path}")


if __name__ == "__main__":
    blender_args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    prompt_value = ""
    output_value = None
    for index, argument in enumerate(blender_args):
        if argument == "--prompt" and index + 1 < len(blender_args):
            prompt_value = blender_args[index + 1]
        if argument == "--output" and index + 1 < len(blender_args):
            output_value = blender_args[index + 1]
    main(prompt_value, output_value)
